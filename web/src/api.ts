const API = 'http://localhost:4000';

export function getBboxParam(map: any) {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}

export async function fetchSegments(bbox: number[]) {
  const res = await fetch(`${API}/segments?bbox=${bbox.join(',')}`);
  return res.json();
}

export async function fetchIncidents(bbox: number[], since='60 days') {
  const res = await fetch(`${API}/incidents?bbox=${bbox.join(',')}&since=${encodeURIComponent(since)}`);
  return res.json();
}
