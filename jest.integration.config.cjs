/**
 * Jest-конфиг интеграционных тестов (Э9): Supertest против AppModule
 * на реальной PostgreSQL (БД создаёт scripts/test-integration.mjs).
 * maxWorkers: 1 — один воркер на процесс: приложение и БД общие,
 * порядок файлов не важен (состояние инициализируется идемпотентно).
 */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests/integration'],
  maxWorkers: 1,
  testTimeout: 90_000,
  extensionsToTreatAsEsm: ['.ts'],
  setupFiles: ['reflect-metadata'],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        useESM: true,
        tsconfig: 'tsconfig.test.json',
      },
    ],
  },
};
