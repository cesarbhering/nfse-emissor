import { construirApp } from './app.js';

const app = construirApp({});
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT || 3000) });
