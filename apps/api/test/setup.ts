import "reflect-metadata";

// Defaults for tests that boot the real AppModule from process.env. Individual tests override or delete them.
process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret-Zx8Qm2Lp7Vt4Rb9Nc3Kd";
process.env.REDIS_URL ??= "redis://localhost:6379";
process.env.QUEUE_WORKER_ENABLED ??= "false";
