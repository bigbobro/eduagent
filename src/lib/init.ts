import { initDatabase } from './db/schema';

let databaseInitialized = false;

export function ensureDatabaseInitialized(): void {
  if (databaseInitialized) return;
  initDatabase();
  databaseInitialized = true;
}
