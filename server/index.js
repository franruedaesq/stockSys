import { openDatabase } from './db/database.js';
import { seedDatabase } from './db/seed.js';
import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || '0.0.0.0';

const db = openDatabase();
seedDatabase(db);

const app = createApp(db);

app.listen(PORT, HOST, () => {
  console.log(`\n  StockSys corriendo en http://localhost:${PORT}`);
  console.log(`  PIN inicial Dueño: 1234  |  Empleado: 0000\n`);
});
