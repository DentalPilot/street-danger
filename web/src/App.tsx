// App.tsx
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MapContainer, TileLayer, Polyline, CircleMarker, Tooltip,
  ZoomControl, useMap, useMapEvents, Pane
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet.heat';
import 'leaflet/dist/leaflet.css';

// ---------- types ----------
type SegmentRow = {
  id: string;
  name: string | null;
  danger_score: number;
  top_crimes?: string | null;
  last_incident_at?: string | null;
  geojson: string;
};
type IncidentRow = {
  id: string;
  type: string;
  severity: number;
  occurred_at: string;
  lat: number;
  lng: number;
  segment_id?: string;
};

// Route geometry we draw
type RouteGeom =
  | { type: 'LineString'; coordinates: [number, number][] }
  | { type: 'MultiLineString'; coordinates: [ [number, number][] ] };

// Optional steps from the API (you already have these)
type Step = { action: string; street: string; meters: number; lat: number; lng: number };

type RouteResp = {
  mode: string;
  geojson: RouteGeom;
  total_cost?: number;
  edges?: number;
  steps?: Step[];
};

const API = (import.meta as any).env?.VITE_API_URL || 'http://localhost:4000';
const BASEMAP = 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png';
const DT_BBOX = [-79.45, 43.62, -79.34, 43.70] as const;
const DEFAULT_CENTER: [number, number] = [43.6532, -79.3832];

// ---------- helpers ----------
function lerp(a: number, b: number, t: number) { return a + (b - a) * t; }
function lerpRGB(a: [number, number, number], b: [number, number, number], t: number) {
  const r = Math.round(lerp(a[0], b[0], t));
  const g = Math.round(lerp(a[1], b[1], t));
  const b3 = Math.round(lerp(a[2], b[2], t));
  return `rgb(${r}, ${g}, ${b3})`;
}

/** 0..100  ->  green (safe) → orange (medium) → red (danger) */
function colorFromScore(score: number) {
  const s = Math.max(0, Math.min(100, score));
  const green:  [number, number, number] = [ 46, 204, 113]; // #2ecc71
  const orange: [number, number, number] = [243, 156,  18]; // #f39c12
  const red:    [number, number, number] = [231,  76,  60]; // #e74c3c
  if (s <= 50)  return lerpRGB(green, orange, s / 50);       // 0..50:  green→orange
  return lerpRGB(orange, red, (s - 50) / 50);                // 50..100: orange→red
}

async function j(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}
function qs(obj: Record<string, any>) {
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => Array.isArray(v) ? `${k}=${encodeURIComponent(v.join(','))}` : `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
}
function routeParts(geom: RouteGeom | null | undefined): [number, number][][] {
  if (!geom) return [];
  if (geom.type === 'LineString') return [geom.coordinates.map(([lng, lat]) => [lat, lng])];
  return geom.coordinates.map(part => part.map(([lng, lat]) => [lat, lng]));
}
function lengthKmFromGeom(geom: RouteGeom | null) {
  if (!geom) return 0;
  const parts = routeParts(geom);
  let sum = 0; const R = 6371; const rad = (x: number) => x * Math.PI / 180;
  for (const pts of parts) {
    for (let i=1;i<pts.length;i++) {
      const [a1,o1] = pts[i-1], [a2,o2] = pts[i];
      const dA = rad(a2-a1), dO = rad(o2-o1);
      const sa = Math.sin(dA/2), so = Math.sin(dO/2);
      const aa = sa*sa + Math.cos(rad(a1))*Math.cos(rad(a2))*so*so;
      sum += 2*R*Math.atan2(Math.sqrt(aa), Math.sqrt(1-aa));
    }
  }
  return sum;
}
const WALK_KMH = 4.8;
function kmToTimeStr(km: number) {
  const mins = Math.round((km / WALK_KMH) * 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins/60), m = mins%60;
  return `${h}h ${m}m`;
}

// --- nav math helpers for step segmentation (to highlight current segment) ---
function toRad(x:number){ return x*Math.PI/180; }
function toDeg(x:number){ return x*180/Math.PI; }
function bearing(a:[number,number], b:[number,number]) {
  const φ1=toRad(a[0]), φ2=toRad(b[0]), Δλ=toRad(b[1]-a[1]);
  const y=Math.sin(Δλ)*Math.cos(φ2);
  const x=Math.cos(φ1)*Math.sin(φ2)-Math.sin(φ1)*Math.cos(φ2)*Math.cos(Δλ);
  return (toDeg(Math.atan2(y,x))+360)%360;
}
function haversine(a:[number,number], b:[number,number]) {
  const R=6371; const dφ=toRad(b[0]-a[0]); const dλ=toRad(b[1]-a[1]);
  const s1=Math.sin(dφ/2), s2=Math.sin(dλ/2);
  const aa=s1*s1+Math.cos(toRad(a[0]))*Math.cos(toRad(b[0]))*s2*s2;
  return 2*R*Math.atan2(Math.sqrt(aa),Math.sqrt(1-aa)); // km
}
function turnWord(delta:number){
  const ad=Math.abs(delta);
  if (ad<15) return 'Continue';
  if (ad<40) return delta>0?'Slight right':'Slight left';
  if (ad<115) return delta>0?'Turn right':'Turn left';
  return delta>0?'Sharp right':'Sharp left';
}
/** Distance in km */
function distKm(a:[number,number], b:[number,number]) {
  return haversine(a,b);
}

/** If route latlngs are reversed, flip them so it starts nearest to `startLL` */
function ensureForward(latlngs:[number,number][], startLL?:[number,number]|null) {
  if (!startLL || latlngs.length < 2) return latlngs;
  const dStart = distKm(startLL, latlngs[0]);
  const dEnd   = distKm(startLL, latlngs[latlngs.length - 1]);
  return (dEnd < dStart) ? [...latlngs].reverse() : latlngs;
}

/** Split a route (LineString/MultiLineString) into step segments by heading change, oriented from startLL. */
function buildStepSegments(
  geom?: RouteGeom | null,
  startLL?: [number, number] | null,
  opts?: { turnThresholdDeg?: number; minMeters?: number }
) {
  const turnThresholdDeg = opts?.turnThresholdDeg ?? 28; // sensitivity
  const minMeters = opts?.minMeters ?? 25;

  // Flatten to [ [lat,lng], ... ] and orient from startLL
  const flatRaw = routeParts(geom).flat();
  const flat = ensureForward(flatRaw, startLL || undefined);
  if (flat.length < 2) return [];

  const steps: { coords: [number,number][], text: string }[] = [];
  let seg: [number,number][] = [flat[0]];
  let prevBear = bearing(flat[0], flat[1]);
  let accum = 0;

  for (let i = 1; i < flat.length; i++) {
    const a = flat[i-1], b = flat[i];
    const br = bearing(a,b);
    const d = haversine(a,b) * 1000; // meters
    const delta = ((br - prevBear + 540) % 360) - 180; // -180..180

    seg.push(b);
    accum += d;

    const bigTurn = Math.abs(delta) > turnThresholdDeg;
    if (bigTurn && accum >= minMeters) {
      steps.push({
        coords: seg.slice(),
        text: `${turnWord(delta)} • ${(accum/1000).toFixed(2)} km`
      });
      seg = [b];
      accum = 0;
    }
    prevBear = br;
  }

  if (seg.length > 1) {
    const km = seg.slice(1).reduce((sum, p, i) => sum + haversine(seg[i], p), 0);
    steps.push({ coords: seg, text: `Continue • ${km.toFixed(2)} km` });
  }
  return steps;
}

function fitToCoords(map: any, coords: [number,number][]) {
  if (!map || !coords || coords.length === 0) return;
  const lats = coords.map(c => c[0]), lngs = coords.map(c => c[1]);
  const south = Math.min(...lats), north = Math.max(...lats);
  const west  = Math.min(...lngs), east  = Math.max(...lngs);
  map.fitBounds([[south, west],[north, east]], { padding: [40,40], animate: true });
}

// ---------- fit map to route once ----------
function FitToRoute({ geom }: { geom: RouteGeom | null | undefined }) {
  const map = useMap();
  useEffect(() => {
    if (!geom || !(geom as any).coordinates) return;
    const coords = (geom as any).coordinates as any;
    const latlngs: [number,number][] =
      geom.type === 'LineString'
        ? coords.map(([lng, lat]: [number,number]) => [lat, lng])
        : (coords as [number,number][][]).flat().map(([lng, lat]) => [lat, lng]);
    if (latlngs.length < 2) return;
    map.fitBounds(L.latLngBounds(latlngs), { padding: [40,40], animate: true });
  }, [map, geom && JSON.stringify((geom as any).coordinates)]);
  return null;
}

// ---------- heat layer ----------
function IncidentsHeat({ points, visible }:{ points:{lat:number;lng:number;severity?:number}[]; visible:boolean; }) {
  const map = useMap(); const layerRef = useRef<any>(null);
  useEffect(() => {
    if (!map) return;
    if (!visible) { if (layerRef.current){ map.removeLayer(layerRef.current); layerRef.current=null; } return; }
    const data = points.map(p => [p.lat, p.lng, Math.max(0.15, Math.min(1, (p.severity ?? 3) / 6))]);
    if (!layerRef.current) {
      layerRef.current = (L as any).heatLayer(data, { radius:22, blur:16, maxZoom:17, minOpacity:0.25 }).addTo(map);
    } else layerRef.current.setLatLngs(data);
    return () => { if (layerRef.current) { map.removeLayer(layerRef.current); layerRef.current=null; } };
  }, [map, visible, points]);
  return null;
}

// ---------- map click to set from/to ----------
function ClickToRoute({ onPick }:{ onPick:(ll:[number,number])=>void }) {
  useMapEvents({ click(e){ onPick([e.latlng.lat, e.latlng.lng]); }});
  return null;
}

// ---------- Nominatim geocoder with bias ----------
async function geocodeNearby(text: string, mapRef: React.MutableRefObject<any>, opts?: { strictInView?: boolean }) {
  const q = text.trim(); if (!q) return [];
  const m = mapRef.current as any | null;
  const center = m ? m.getCenter() : { lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] };
  const bounds = m ? m.getBounds() : null;

  const p = new URLSearchParams({
    format: 'json', addressdetails: '1', namedetails: '1', extratags: '1',
    limit: '8', countrycodes: 'ca', q
  });
  p.set('lat', String(center.lat)); p.set('lon', String(center.lng));
  if (bounds) {
    p.set('viewbox', `${bounds.getWest()},${bounds.getNorth()},${bounds.getEast()},${bounds.getSouth()}`);
    if (opts?.strictInView) p.set('bounded', '1');
  } else { p.set('viewbox','-79.50,43.70,-79.25,43.60'); p.set('bounded','1'); }

  const url = `https://nominatim.openstreetmap.org/search?${p.toString()}`;
  const r = await fetch(url, { headers: { 'Accept-Language': 'en-CA' }});
  if (!r.ok) return []; const data = await r.json(); return Array.isArray(data) ? data : [];
}

// ---------- MAIN ----------
export default function App() {
  const mapRef = useRef<any>(null);
  const [activeTab, setActiveTab] = useState<'streets'|'heat'>('streets');

  // Data
  const [segments, setSegments] = useState<SegmentRow[]>([]);
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [since, setSince] = useState<'60 days'|'90 days'|'180 days'|'365 days'>('90 days');

  // keep scale in state but always "relative" (no UI)
  const [scale] = useState<'relative' | 'absolute'>('relative');

  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string|null>(null);

  // Filters
  const ALL_TYPES = ['Assault','Robbery','Break and Enter','Auto Theft','Theft From Vehicle','Theft','Mischief'] as const;
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [minSeverity, setMinSeverity] = useState(1);
  const [tod, setTod] = useState('');
  const [dow, setDow] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  function toggleType(t: string) { setSelectedTypes(p => p.includes(t) ? p.filter(x=>x!==t) : [...p,t]); }

  // Routing
  const [fromPt, setFromPt] = useState<[number,number] | null>(null);
  const [toPt, setToPt] = useState<[number,number] | null>(null);
  const [fastRoute, setFastRoute] = useState<RouteResp | null>(null);
  const [safeRoute, setSafeRoute] = useState<RouteResp | null>(null);
  const [routing, setRouting] = useState(false);
  const [routeErr, setRouteErr] = useState<string|null>(null);
  const hasRoute = !!(fastRoute?.geojson || safeRoute?.geojson);

  // Steps from API (for right panel text)
  const steps: Step[] = (safeRoute?.steps || fastRoute?.steps || []);

  // Derived nav segments (for highlighting on map)
  const [navSteps, setNavSteps] = useState<{ coords:[number,number][], text:string }[]>([]);
  const [navIndex, setNavIndex] = useState(0);
  const [navMode, setNavMode]   = useState(false);

  // Geolocation while navigating
  const watchIdRef = useRef<number| null>(null);
  const [userPos, setUserPos] = useState<[number,number] | null>(null);

  // Address fields
  const [fromText, setFromText] = useState(''); const [toText, setToText] = useState('');
  const [fromSug, setFromSug] = useState<any[]>([]); const [toSug, setToSug] = useState<any[]>([]);
  const [activeField, setActiveField] = useState<'from'|'to'|null>(null);

  // URL share (keep since/coords stable)
  function setUrlFromState() {
    const p = new URLSearchParams();
    if (fromPt) p.set('from', `${fromPt[0].toFixed(6)},${fromPt[1].toFixed(6)}`);
    if (toPt) p.set('to', `${toPt[0].toFixed(6)},${toPt[1].toFixed(6)}`);
    p.set('since', since);
    history.replaceState(null, '', `${location.pathname}?${p.toString()}`);
  }
  useEffect(() => { setUrlFromState(); }, [fromPt, toPt, since]);

  useEffect(() => {
    const sp = new URLSearchParams(location.search);
    const parseLL = (v:string|null)=> {
      if(!v) return null;
      const [la,lo]=v.split(',').map(n=>Number(n.trim()));
      return (Number.isFinite(la)&&Number.isFinite(lo))?[la,lo] as [number,number]:null;
    };
    const f=parseLL(sp.get('from')); const t=parseLL(sp.get('to'));
    const s=sp.get('since');
    if (s && (s==='60 days'||s==='90 days'||s==='180 days'||s==='365 days')) setSince(s as any);
    if (f) { setFromPt(f); setFromText(`${f[0].toFixed(5)}, ${f[1].toFixed(5)}`); }
    if (t) { setToPt(t); setToText(`${t[0].toFixed(5)}, ${t[1].toFixed(5)}`); }
  }, []);

  // Load data by bbox
  async function loadByBbox(bbox: number[]) {
    setLoading(true); setErr(null);
    try {
      const params = qs({ bbox: bbox.join(','), since, scale, minSeverity, types: selectedTypes, tod, dow });
      const [segs, incs] = await Promise.all([ j(`${API}/segments?${params}`), j(`${API}/incidents?${params}`) ]);
      setSegments(Array.isArray(segs)?segs:[]); setIncidents(Array.isArray(incs)?incs:[]);
    } catch (e:any) { console.error(e); setErr(e?.message || String(e)); }
    finally { setLoading(false); }
  }
  function loadVisibleFromMap() {
    const m = mapRef.current; if (!m) return;
    const b = m.getBounds();
    loadByBbox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
  }
  useEffect(() => { loadByBbox([...DT_BBOX]); }, [since, selectedTypes, minSeverity, tod, dow]);
  useEffect(() => {
    const m = mapRef.current; if (!m) return;
    const h = () => { clearTimeout((h as any)._t); (h as any)._t = setTimeout(loadVisibleFromMap, 200); };
    m.on('moveend zoomend', h); return () => m.off('moveend zoomend', h);
  }, [mapRef.current, since]);

  // Routing
  async function fetchRoute(mode:'fast'|'safe') {
    if (!fromPt || !toPt) return null;
    const from = `${fromPt[1]},${fromPt[0]}`; const to = `${toPt[1]},${toPt[0]}`;
    const r = await fetch(`${API}/route?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&mode=${mode}`);
    if (r.status===404) return null; if (!r.ok) throw new Error(`${mode} route failed: ${r.status}`);
    return r.json() as Promise<RouteResp>;
  }
  useEffect(() => {
    (async () => {
      if (!fromPt || !toPt) return;
      setRouting(true); setRouteErr(null); setNavMode(false); setNavIndex(0);
      try {
        const [fast, safe] = await Promise.allSettled([fetchRoute('fast'), fetchRoute('safe')]);
        const fr = fast.status==='fulfilled'?fast.value:null;
        const sr = safe.status==='fulfilled'?safe.value:null;
        setFastRoute(fr);
        setSafeRoute(sr);
        // derive nav segments for highlighting (prefer safe)
        const chosen = sr?.geojson ?? fr?.geojson ?? null;
        setNavSteps(buildStepSegments(chosen, fromPt));
        setNavIndex(0);
      } catch(e:any) { console.error(e); setRouteErr(e?.message || 'routing failed'); setFastRoute(null); setSafeRoute(null); }
      finally { setRouting(false); }
    })();
  }, [fromPt, toPt]);

  // Clear route + reset map
  function clearRoute() {
    setFromPt(null); setToPt(null);
    setFastRoute(null); setSafeRoute(null);
    setRouteErr(null);
    setFromText(''); setToText('');
    setFromSug([]); setToSug([]);
    setNavSteps([]); setNavIndex(0); setNavMode(false);

    const p = new URLSearchParams(location.search); p.delete('from'); p.delete('to');
    history.replaceState(null, '', `${location.pathname}?${p.toString()}`);

    if (mapRef.current) {
      const m = mapRef.current;
      try { m.closePopup(); m.closeTooltip(); } catch {}
      m.setView(DEFAULT_CENTER, 13, { animate:true });
    }
  }

  // Use my location (sets FROM)
  function useMyLocation() {
    if (!navigator.geolocation) { alert('Geolocation not available'); return; }
    navigator.geolocation.getCurrentPosition(
      pos => {
        const ll:[number,number] = [pos.coords.latitude, pos.coords.longitude];
        setFromPt(ll); setFromText(`${ll[0].toFixed(5)}, ${ll[1].toFixed(5)}`);
        setUserPos(ll);
        if (mapRef.current) mapRef.current.setView(ll, 15);
      },
      err => { alert('Unable to get your location'); console.error(err); },
      { enableHighAccuracy:true, timeout:10000 }
    );
  }

  // Type-ahead
  async function handleTypeAhead(kind:'from'|'to', val:string) {
    const res = await geocodeNearby(val, mapRef);
    if (kind==='from') setFromSug(res); else setToSug(res);
  }
  function pickSuggestion(kind:'from'|'to', s:any) {
    const ll:[number,number] = [Number(s.lat), Number(s.lon)];
    const label = s.namedetails?.name || s.name || (s.display_name?.split(',')[0] ?? s.display_name);
    if (kind==='from') { setFromText(label); setFromPt(ll); setFromSug([]); }
    else { setToText(label); setToPt(ll); setToSug([]); }
  }

  // Route latlngs for badge time/distance
  const routeLatLngs = useMemo<[number,number][] | null>(() => {
    const geom = (safeRoute?.geojson || fastRoute?.geojson);
    if (!geom) return null;
    const parts = routeParts(geom);
    return parts.length ? parts.flat() : null;
  }, [safeRoute, fastRoute]);

  // Autofit when step changes during nav
  useEffect(() => {
    if (!navMode || !navSteps.length) return;
    const seg = navSteps[navIndex];
    if (seg?.coords) try { fitToCoords(mapRef.current, seg.coords); } catch {}
  }, [navMode, navIndex, navSteps]);

  // ---------- UI ----------
  return (
    <div style={{ height:'100vh', width:'100vw' }}>
      <div className="hud">
        <span style={{ fontWeight:600 }}>
          {loading ? 'Loading…' : `Segments: ${segments.length} • Incidents: ${incidents.length}`}
        </span>

        <div className="tabs">
          <button className={`tab ${activeTab==='streets'?'tab--on':''}`} onClick={()=>setActiveTab('streets')}>Streets</button>
          <button className={`tab ${activeTab==='heat'?'tab--on':''}`} onClick={()=>setActiveTab('heat')}>Heatmap</button>
        </div>

        <label className="hud-field">Timeframe:
          <select value={since} onChange={e=>{ setSince(e.target.value as any); setTimeout(loadVisibleFromMap,0); }}>
            <option>60 days</option><option>90 days</option><option>180 days</option><option>365 days</option>
          </select>
        </label>

        <button onClick={()=>setShowFilters(s=>!s)}>{showFilters?'Hide Filters':'Filters'}</button>

        {showFilters && (
          <div className="filters">
            <div className="filters-row">
              <span className="filters-label">Types:</span>
              <div className="chips">
                {ALL_TYPES.map(t => (
                  <label key={t} className={`chip ${selectedTypes.includes(t)?'chip--on':''}`}>
                    <input type="checkbox" checked={selectedTypes.includes(t)} onChange={()=>toggleType(t)} style={{display:'none'}} />
                    {t}
                  </label>
                ))}
              </div>
            </div>
            <div className="filters-row">
              <label className="filters-label">Min severity:</label>
              <select value={minSeverity} onChange={e=>setMinSeverity(Number(e.target.value))}>
                <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option>
                <option value={4}>4</option><option value={5}>5</option><option value={6}>6</option>
              </select>
            </div>
            <div className="filters-row">
              <label className="filters-label">Time:</label>
              <select value={tod} onChange={e=>setTod(e.target.value)}>
                <option value="">All</option>
                <option value="7-10">Morning (7–10)</option>
                <option value="10-16">Day (10–16)</option>
                <option value="16-22">Evening (16–22)</option>
                <option value="22-5">Night (22–5)</option>
              </select>
            </div>
            <div className="filters-row">
              <label className="filters-label">Days:</label>
              <select value={dow} onChange={e=>setDow(e.target.value)}>
                <option value="">All</option>
                <option value="weekday">Weekdays</option>
                <option value="weekend">Weekends</option>
              </select>
            </div>
          </div>
        )}

        {/* Route bar */}
        {activeTab !== 'heat' && (
          <>
            <div className="routebar" style={{ display:'flex', gap:8, alignItems:'stretch', flexWrap:'wrap' }}>
              {/* FROM (+ my location) */}
              <div className="routebox" style={{ position:'relative' }}>
                <input
                  placeholder="From (address or place)"
                  value={fromText}
                  onChange={e => { setFromText(e.target.value); setActiveField('from'); handleTypeAhead('from', e.target.value); }}
                  onFocus={() => setActiveField('from')}
                  style={{ paddingRight:36 }}
                />
                <button title="Use my location" onClick={useMyLocation} className="loc-btn">📍</button>
                {!!fromSug.length && activeField==='from' && (
                  <div className="sugs">
                    {fromSug.map((s,i)=>(
                      <div key={i} className="sug" onClick={()=>pickSuggestion('from',s)}>
                        <div style={{fontWeight:600, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis'}}>
                          {s.namedetails?.name || s.name || (s.display_name?.split(',')[0] ?? s.display_name)}
                        </div>
                        <div style={{fontSize:12, color:'#666', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis'}}>
                          {[
                            (s.class&&s.type)?(s.type.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase())):null,
                            s.address?.neighbourhood || s.address?.suburb,
                            s.address?.city || s.address?.town || s.address?.village,
                            s.address?.state || 'ON'
                          ].filter(Boolean).join(' • ')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* swap */}
              <button
                className="swap-btn"
                title="Swap start ↔ end"
                onClick={() => {
                  if (!fromPt && !toPt) return;
                  const f=fromPt, t=toPt, ft=fromText, tt=toText;
                  setFromPt(t as any); setToPt(f as any); setFromText(tt); setToText(ft);
                }}
              >↔</button>

              {/* TO */}
              <div className="routebox" style={{ position:'relative' }}>
                <input
                  placeholder="To (address or place)"
                  value={toText}
                  onChange={e => { setToText(e.target.value); setActiveField('to'); handleTypeAhead('to', e.target.value); }}
                  onFocus={() => setActiveField('to')}
                />
                {!!toSug.length && activeField==='to' && (
                  <div className="sugs">
                    {toSug.map((s,i)=>(
                      <div key={i} className="sug" onClick={()=>pickSuggestion('to',s)}>
                        <div style={{fontWeight:600, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis'}}>
                          {s.namedetails?.name || s.name || (s.display_name?.split(',')[0] ?? s.display_name)}
                        </div>
                        <div style={{fontSize:12, color:'#666', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis'}}>
                          {[
                            (s.class&&s.type)?(s.type.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase())):null,
                            s.address?.neighbourhood || s.address?.suburb,
                            s.address?.city || s.address?.town || s.address?.village,
                            s.address?.state || 'ON'
                          ].filter(Boolean).join(' • ')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button className="btn" onClick={()=>{
                (async()=>{
                  if (!fromPt && fromText) { const r=await geocodeNearby(fromText, mapRef); if (r[0]) setFromPt([+r[0].lat,+r[0].lon]); }
                  if (!toPt && toText) { const r=await geocodeNearby(toText, mapRef); if (r[0]) setToPt([+r[0].lat,+r[0].lon]); }
                })();
              }}>Route</button>

              <button className="btn" onClick={clearRoute}>Clear</button>

              {routing && <span className="toast"><span className="spinner"/>Calculating route…</span>}
              {routeErr && <span className="toast" style={{color:'#c00'}}>Route error: {routeErr}</span>}

              {(fastRoute || safeRoute) && (() => {
                const fastKm = fastRoute?.total_cost ?? lengthKmFromGeom(fastRoute?.geojson || null);
                const safeKm = safeRoute?.total_cost ?? lengthKmFromGeom(safeRoute?.geojson || null);
                const delta = fastKm ? Math.round(((safeKm-fastKm)/fastKm)*100) : 0;
                return (
                  <div className="routebadge" style={{display:'flex', gap:8, alignItems:'center'}}>
                    <span><b>Fastest</b>: {fastKm.toFixed(1)} km • {kmToTimeStr(fastKm)}</span>
                    {safeRoute && <span> | <b>Safest</b>: {safeKm.toFixed(1)} km • {kmToTimeStr(safeKm)} {fastKm?`(${delta>=0?`+${delta}%`:`${delta}%`})`:''}</span>}
                  </div>
                );
              })()}
            </div>

            {/* Navigation controls */}
            {navSteps.length>0 && (
              <div style={{display:'flex', gap:8, alignItems:'center', flexWrap:'wrap'}}>
                {!navMode ? (
                  <button
                    className="btn btn--primary"
                    onClick={() => {
                      if (!navSteps.length) return;
                      setNavMode(true);
                      setNavIndex(0);
                      try { fitToCoords(mapRef.current, navSteps[0].coords); } catch {}
                    }}
                  >
                    Start navigation
                  </button>
                ) : (
                  <>
                    <button className="btn" onClick={() => {
                      setNavIndex(i => {
                        const n = Math.max(0, i - 1);
                        try { fitToCoords(mapRef.current, navSteps[n].coords); } catch {}
                        return n;
                      });
                    }}>◀ Prev</button>
                    <div className="routebadge">Step {navIndex+1}/{navSteps.length}: {navSteps[navIndex]?.text}</div>
                    <button className="btn" onClick={() => {
                      setNavIndex(i => {
                        const n = Math.min(navSteps.length - 1, i + 1);
                        try { fitToCoords(mapRef.current, navSteps[n].coords); } catch {}
                        return n;
                      });
                    }}>Next ▶</button>
                    <button className="btn btn--danger" onClick={() => setNavMode(false)}>End</button>
                  </>
                )}
              </div>
            )}

            {err && <span style={{ color:'#c00', fontSize:12 }}>Error: {err}</span>}
          </>
        )}
      </div>

      {/* MAP */}
      <MapContainer
        center={DEFAULT_CENTER}
        zoom={13}
        zoomControl={false}
        style={{height:'100%',width:'100%'}}
        whenCreated={(m)=> (mapRef.current = m)}
      >
        <IncidentsHeat points={incidents} visible={activeTab === 'heat'} />
        <ZoomControl position="topleft" />
        <TileLayer attribution="© OpenStreetMap, © CARTO" url={BASEMAP} />

        {/* panes so routes sit above heat */}
        <Pane name="heat" style={{ zIndex:400 }} />
        <Pane name="routes" style={{ zIndex:650 }} />

        {/* Click to set From/To */}
        {activeTab!=='heat' && (
          <ClickToRoute onPick={(ll)=>{
            setActiveField(null);
            if (!fromPt) { setFromPt(ll); setFromText(`${ll[0].toFixed(5)}, ${ll[1].toFixed(5)}`); }
            else if (!toPt) { setToPt(ll); setToText(`${ll[0].toFixed(5)}, ${ll[1].toFixed(5)}`); }
            else {
              setFromPt(ll); setFromText(`${ll[0].toFixed(5)}, ${ll[1].toFixed(5)}`);
              setToPt(null); setToText(''); setFastRoute(null); setSafeRoute(null);
              setNavSteps([]); setNavMode(false); setNavIndex(0);
            }
          }}/>
        )}

        {/* Start/End markers */}
        {activeTab!=='heat' && fromPt && <CircleMarker center={fromPt} radius={7} pathOptions={{color:'#2b8a3e',weight:3,fillOpacity:0.9}}><Tooltip>Start</Tooltip></CircleMarker>}
        {activeTab!=='heat' && toPt &&   <CircleMarker center={toPt} radius={7} pathOptions={{color:'#c92a2a',weight:3,fillOpacity:0.9}}><Tooltip>End</Tooltip></CircleMarker>}

        {/* Fastest route: dashed gray */}
        {activeTab!=='heat' && fastRoute?.geojson && routeParts(fastRoute.geojson).map((pts,i)=>(
          <Polyline key={`fast-${i}`} pane="routes" positions={pts} pathOptions={{ color:'#666', weight:6, opacity:0.95, dashArray:'8 6', lineCap:'round' }}>
            <Tooltip sticky>Fastest route</Tooltip>
          </Polyline>
        ))}

        {/* Safest route: blue w/ white casing */}
        {activeTab!=='heat' && safeRoute?.geojson && routeParts(safeRoute.geojson).map((pts,i)=>(
          <>
            <Polyline key={`safe-case-${i}`} pane="routes" positions={pts} pathOptions={{ color:'#fff', weight:10, opacity:0.95, lineCap:'round' }} />
            <Polyline key={`safe-${i}`} pane="routes" positions={pts} pathOptions={{ color:'#1f78b4', weight:6, opacity:1, lineCap:'round' }}>
              <Tooltip sticky>Safest route</Tooltip>
            </Polyline>
          </>
        ))}

        {/* Current nav step highlight */}
        {activeTab!=='heat' && navMode && navSteps[navIndex]?.coords && (
          <>
<Polyline
  key={`safe-${i}`}
  pane="routes"
  positions={pts}
  pathOptions={{ color:'#1f78b4', weight:6, opacity:0.8, lineCap:'round' }}
>
  <Tooltip sticky>Safest route</Tooltip>
</Polyline>

          </>
        )}

        {/* Street heat lines */}
        {segments.flatMap((row) => {
          try {
            const g = JSON.parse(row.geojson || '{}');
            const lines: [number, number][][] =
              g.type === 'LineString' ? [g.coordinates] :
              g.type === 'MultiLineString' ? g.coordinates : [];
            return lines.map((line, idx) => (
              <Polyline
                key={`${row.id}-${idx}`}
                pane="heat"
                positions={line.map(([lng, lat]) => [lat, lng])}
                pathOptions={{
                  color: colorFromScore(row.danger_score),
                  weight: hasRoute ? 6 : 8,
                  opacity: (activeTab === 'heat') ? 0.18 : (hasRoute ? 0.25 : 0.72),
                }}
              >
                <Tooltip sticky>
                  <div style={{fontSize:13, lineHeight:1.3}}>
                    <div style={{fontWeight:600}}>{row.name || '(unnamed)'}</div>
                    <div>Danger Score: <b>{row.danger_score}</b></div>
                    <div>{row.top_crimes || '—'}</div>
                    <div>Last: {row.last_incident_at ? row.last_incident_at.slice(0,10) : '—'}</div>
                  </div>
                </Tooltip>
              </Polyline>
            ));
          } catch { return []; }
        })}

        {/* optional incident dots (hidden on heat tab) */}
        {activeTab!=='heat' && incidents.map(i => (
          typeof i.lat==='number' && typeof i.lng==='number'
            ? <CircleMarker key={i.id} center={[i.lat,i.lng]} radius={5}>
                <Tooltip><div style={{fontSize:13}}><b>{i.type}</b><br/>{new Date(i.occurred_at).toDateString()}</div></Tooltip>
              </CircleMarker>
            : null
        ))}

        {/* Auto-fit to whichever whole route exists (once) */}
        {(safeRoute?.geojson || fastRoute?.geojson) && <FitToRoute geom={safeRoute?.geojson ?? fastRoute?.geojson} />}
      </MapContainer>

      {/* Directions list (right) */}
      {activeTab!=='heat' && steps.length>0 && (
        <div style={{
          position:'absolute', right:12, bottom:12, zIndex:1000,
          maxHeight:'45vh', overflow:'auto',
          background:'#fff', border:'1px solid #ddd', borderRadius:12, boxShadow:'0 8px 24px rgba(0,0,0,.12)',
          padding:10, width:280
        }}>
          <div style={{fontWeight:700, marginBottom:6}}>Directions</div>
          {steps.map((s,idx)=>(
            <div
              key={idx}
              onClick={()=>{ setNavIndex(Math.min(idx, navSteps.length-1)); if(mapRef.current && navSteps[idx]) fitToCoords(mapRef.current, navSteps[idx].coords); }}
              style={{
                padding:'6px 8px', borderRadius:8, cursor:'pointer',
                background: idx===navIndex ? '#e7f1ff' : 'transparent'
              }}
            >
              <div style={{fontWeight:600}}>{s.action}{s.street ? ` onto ${s.street}` : ''}</div>
              <div style={{fontSize:12, color:'#555'}}>{s.meters} m</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
