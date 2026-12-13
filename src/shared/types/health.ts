export interface HealthData {
  status: 'ok';
  db: 'up' | 'down';
  version: string;
}
