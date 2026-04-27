import 'dotenv/config';
import Fastify from 'fastify';
import cors from 'fastify-cors';
import { registerIncidentRoutes } from './routes/incidents';
import { registerSegmentRoutes } from './routes/segments';

const app = Fastify({ logger: true });
app.register(cors, { origin: true });

app.get('/health', async () => ({ ok: true }));

registerIncidentRoutes(app);
registerSegmentRoutes(app);

const port = Number(process.env.PORT || 4000);
app.listen(port, '0.0.0.0').then(() => {
  console.log(`API listening on http://localhost:${port}`);
});
