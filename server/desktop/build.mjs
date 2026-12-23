// Construit app.js : App.tsx et src/ du téléphone, tels quels, avec react-native-web et les remplacements de server/shims.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ici = path.dirname(fileURLToPath(import.meta.url)), racine = path.join(ici, '..', '..');
const { build } = createRequire(path.join(ici, '..', 'package.json'))('esbuild');
const s = (f) => path.join(ici, 'shims', f), pc = (f) => path.join(ici, '..', 'shims', f), m = (f) => path.join(racine, 'node_modules', f);
const nodeOnly = { name: 'node', setup(b) { b.onResolve({ filter: /^node:/ }, (a) => ({ path: a.path, external: true })); } };
await build({
  entryPoints: [path.join(ici, 'entree.tsx')], outfile: path.join(ici, 'app.js'), bundle: true, format: 'iife', platform: 'browser', target: 'chrome140', minify: true, sourcemap: false, logLevel: 'warning',
  plugins: [nodeOnly], jsx: 'automatic', tsconfigRaw: {}, nodePaths: [path.join(racine, 'node_modules'), path.join(ici, 'node_modules')],
  resolveExtensions: ['.web.tsx', '.web.ts', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.json'], mainFields: ['browser', 'module', 'main'],
  loader: { '.js': 'jsx', '.png': 'dataurl', '.ttf': 'dataurl' },
  define: { __DEV__: 'false', 'process.env.NODE_ENV': '"production"', 'process.env.EXPO_OS': '"web"', global: 'globalThis' },
  alias: {
    'react-native': s('react-native.ts'), 'react-native-web': path.join(ici, 'node_modules', 'react-native-web'), react: m('react'), 'react-dom': path.join(ici, 'node_modules', 'react-dom'),
    '@expo/vector-icons': s('icones.tsx'), 'expo-updates': s('divers.ts'), 'expo-constants': s('divers.ts'), 'expo-secure-store': s('divers.ts'),
    'expo-file-system': pc('expo-file-system.ts'), 'expo-sqlite': pc('expo-sqlite.ts'), '@react-native-async-storage/async-storage': pc('async-storage.ts'),
    'expo-notifications': pc('expo-misc.ts'), 'expo-task-manager': pc('expo-misc.ts'), 'expo-background-task': pc('expo-misc.ts'), 'expo-modules-core': pc('expo-misc.ts'),
  },
});
console.log('app.js prêt');

// --installer : copie l'app dans <serveur>/bureau, où pointe l'icône du bureau (indépendante du dépôt).
if (process.argv.includes('--installer')) {
  const bureau = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'bureau');
  fs.mkdirSync(path.join(bureau, 'app'), { recursive: true });
  for (const f of ['app.js', 'main.cjs', 'donnees.cjs', 'index.html', 'package.json', 'adlane.ico']) fs.copyFileSync(path.join(ici, f), path.join(bureau, 'app', f));
  const exe = path.join(ici, 'node_modules', 'electron', 'dist');
  if (!fs.existsSync(path.join(bureau, 'electron', 'electron.exe')) && fs.existsSync(path.join(exe, 'electron.exe'))) fs.cpSync(exe, path.join(bureau, 'electron'), { recursive: true });
  console.log('app desktop installée');
}
