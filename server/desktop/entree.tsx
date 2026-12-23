// Entrée de l'app desktop : même App.tsx que le téléphone.
import { AppRegistry } from 'react-native';
import { initDatabase } from '../../src/database/storage';
import { syncDataFromGitHub } from '../../src/core/gitAutoSync';
import { setDesktop } from '../../src/core/serverMode';
import App from '../../App';

setDesktop();
/** Paris posés, leçons et rapports : base du téléphone, lue dans sa sauvegarde. */
const relireBase = () => syncDataFromGitHub().catch(() => null);
(globalThis as any).require('electron').ipcRenderer.on('donnees', relireBase);

void (async () => {
  await initDatabase().catch(console.error);
  await Promise.race([relireBase(), new Promise((r) => setTimeout(r, 8000))]);
  AppRegistry.registerComponent('adlane', () => App);
  AppRegistry.runApplication('adlane', { rootTag: document.getElementById('root') });
})();
