// Modules du téléphone sans objet sur PC : mises à jour OTA, constantes Expo, stockage des clés.
import * as fs from 'node:fs';
import * as path from 'node:path';
export const isEnabled = false, projectId = undefined;
export const updateId = null, channel = null, runtimeVersion = null, createdAt = null, isEmbeddedLaunch = true;
export const checkForUpdateAsync = async () => ({ isAvailable: false });
export const fetchUpdateAsync = async () => ({ isNew: false });
export const reloadAsync = async () => {};
export default { expoConfig: { version: '1.0.0', name: 'APP adlane' }, manifest: null };

// Clés : lues dans celles du serveur du PC (jamais recopiées) ; une clé modifiée ici ne vaut que pour cette fenêtre.
const lire = (f: string): Record<string, string | null> => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const ici = () => path.join(process.env.ADLANE_SERVER_DIR!, 'secrets.json'), serveur = () => path.join(process.env.ADLANE_BUREAU_SERVEUR!, 'secrets.json');
export async function getItemAsync(k: string): Promise<string | null> { const a = lire(ici()); return k in a ? a[k] : lire(serveur())[k] ?? null; }
export async function setItemAsync(k: string, v: string | null): Promise<void> { fs.writeFileSync(ici(), JSON.stringify({ ...lire(ici()), [k]: v }), { mode: 0o600 }); }
export const deleteItemAsync = (k: string) => setItemAsync(k, null);
