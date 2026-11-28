import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { server: 'src/server.ts', 'migrate-cli': 'src/db/migrate-cli.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // bundle our own workspace code (@ansam/domain); keep npm packages external
  noExternal: [/^@ansam\//],
});
