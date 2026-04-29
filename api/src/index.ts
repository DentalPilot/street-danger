import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { registerSegmentRoutes } from './routes/segments';
import { registerIncidentRoutes } from './routes/incidents';
import { registerRouteRoutes } from './routes/route';

const app = Fastify({ logger: true });

app.register(cors, { origin: true });

app.get('/health', async () => ({ ok: true }));

registerSegmentRoutes(app);
registerIncidentRoutes(app);
registerRouteRoutes(app);

const port = Number(process.env.PORT || 4000);
app.listen({ port, host: '0.0.0.0' })
  .then(() => console.log(`API listening on http://localhost:${port}`))
  .catch(err => { console.error(err); process.exit(1); });
