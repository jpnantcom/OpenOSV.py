export default {
  server: { host: '127.0.0.1', port: 5380, strictPort: true, watch: { ignored: ['**/.openosv/**', '**/.build/**'] } },
  preview: { host: '127.0.0.1', port: 5380, strictPort: true },
  build: { target: 'es2022' }
}
