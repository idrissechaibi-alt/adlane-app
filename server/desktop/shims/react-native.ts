// react-native → react-native-web, avec de vraies boîtes de dialogue (Alert est vide dans react-native-web).
// @ts-nocheck
export * from 'react-native-web';
export const Alert = {
  alert(titre: string, message?: string, boutons?: Array<{ text?: string; style?: string; onPress?: () => void }>) {
    const texte = [titre, message].filter(Boolean).join('\n\n');
    const oui = (boutons ?? []).filter((b) => b.style !== 'cancel'), non = (boutons ?? []).find((b) => b.style === 'cancel');
    if (!boutons || boutons.length < 2) { window.alert(texte); boutons?.[0]?.onPress?.(); return; }
    for (const b of oui) if (window.confirm(oui.length > 1 || b.text !== 'OK' ? `${texte}\n\n→ ${b.text} ?` : texte)) { b.onPress?.(); return; }
    non?.onPress?.();
  },
};
// Retirés de react-native-web 0.22, encore utilisés par l'app et ses bibliothèques.
export const InteractionManager = {
  runAfterInteractions(tache?: any) {
    const p = new Promise((r) => setTimeout(r, 0)).then(() => (typeof tache === 'function' ? tache() : tache?.gen?.()));
    return { then: p.then.bind(p), done: p.then.bind(p), cancel() {} };
  },
  createInteractionHandle: () => 1,
  clearInteractionHandle() {},
};
export const Touchable = { Mixin: {} };
