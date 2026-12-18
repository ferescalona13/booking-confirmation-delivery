// Loads .env, if there is one, into process.env. Variables already set in the
// shell win. main.ts imports this file first: ES modules run in import order,
// so it runs before any module that reads process.env.
try {
  process.loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
