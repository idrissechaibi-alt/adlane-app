// Écran Paramètres : Configuration Omniroute + API Football
// Configure Omniroute, clés API football, et préférences système

import React, { useState, useEffect, useMemo } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TextInput,
  TouchableOpacity,
  SafeAreaView,
  Alert,
  Switch,
  ActivityIndicator,
  Modal,
  FlatList
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getAPIConfig, saveAPIConfig, APIConfig, incrementRequestCount } from '../api/multiAPIManager';
import { DEFAULT_OMNIROUTE_CONFIG } from '../core/omniroute';
import { checkAllProviders, checkProvider, getModelStatsForEndpoint, getRouteLeaderboard, probeModels, PROBE_MAX_MODELS, ProviderCheck } from '../core/llmRouter';
import { LlmProvider } from '../types';
import { TelegramConfig, sendTelegramMessage } from '../core/telegram';
import { sendInternationalBreakCalendarNow } from '../core/internationalBreakNotify';
import AsyncStorage from '../core/kvStore';
import Hero from '../components/Hero';

const OMNIROUTE_CONFIG_KEY = '@omniroute_config';
const TELEGRAM_CONFIG_KEY = '@telegram_config';

const DEFAULT_TELEGRAM: TelegramConfig = { botToken: '', chatId: '', enabled: false };

// Mots-clés courants pour repérer les agents de scraping/recherche web dans
// un catalogue Omniroute qui peut exposer 1000+ agents — impossible de savoir
// à l'avance comment ils sont nommés sur CE déploiement précis (self-hosted,
// propre à l'utilisateur), donc large plutôt que restrictif.
const SCRAPING_KEYWORDS = /scrap|crawl|spider|browser|playwright|puppeteer|selenium|extract|fetch|firecrawl|jina|reader|web[-_ ]?search|research|http|curl/i;

interface OmnirouteConfig {
  endpoint: string;
  apiKey: string;
  selectedModel: string;
  enabled: boolean;
  extraProviders?: LlmProvider[];
}

function describeCheck(check: ProviderCheck): string {
  if (!check.ok) return `❌ ${check.name} : ${check.error ?? 'injoignable'} (${check.latencyMs} ms)`;
  return (
    `✅ ${check.name} : répond en ${check.latencyMs} ms, ${check.readyModels ?? 0} modèle(s) prêt(s)` +
    (check.configuredTotal > 0
      ? `, dont ${check.configuredReady ?? 0}/${check.configuredTotal} de tes modèles choisis`
      : '')
  );
}

// Mêmes valeurs par défaut que src/core/omniroute.ts (endpoint Termux local +
// les 5 agents de base), pour que le premier écran affiché avant toute
// sauvegarde corresponde à ce que ScoutingScreen utilisera réellement.
const DEFAULT_OMNIROUTE: OmnirouteConfig = {
  endpoint: DEFAULT_OMNIROUTE_CONFIG.endpoint,
  apiKey: '',
  selectedModel: DEFAULT_OMNIROUTE_CONFIG.selectedModel,
  enabled: false
};

export default function SettingsScreen({ navigation }: any) {
  // Omniroute
  const [omniroute, setOmniroute] = useState<OmnirouteConfig>(DEFAULT_OMNIROUTE);

  // API Football
  const [apiConfig, setApiConfig] = useState<APIConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  // Telegram
  const [telegram, setTelegram] = useState<TelegramConfig>(DEFAULT_TELEGRAM);
  const [testingTelegram, setTestingTelegram] = useState(false);

  // Sélecteur de modèles Omniroute (endpoint /models expose parfois 1000+ agents,
  // impossible à taper à la main : on charge la liste et on coche dedans)
  const [modelPickerVisible, setModelPickerVisible] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [modelSearch, setModelSearch] = useState('');
  const [pendingSelection, setPendingSelection] = useState<Set<string>>(new Set());
  const [scrapingFilterActive, setScrapingFilterActive] = useState(false);
  const [testingAllProviders, setTestingAllProviders] = useState(false);
  /** Fournisseur dont on choisit les modèles : 'primary' ou l'id d'un fournisseur supplémentaire. */
  const [pickerTarget, setPickerTarget] = useState<string>('primary');
  /** Avancement du test réel des modèles avant l'ouverture de la liste. */
  const [probeProgress, setProbeProgress] = useState<{ target: string; done: number; total: number } | null>(null);
  const [pickerLatency, setPickerLatency] = useState<Record<string, number>>({});
  const [pickerWeb, setPickerWeb] = useState<Record<string, boolean>>({});
  const [pickerStats, setPickerStats] = useState<Record<string, { ok: number; fail: number; avgMs: number | null }>>({});
  const [testingProviderId, setTestingProviderId] = useState<string | null>(null);

  useEffect(() => {
    loadConfigs();
  }, []);

  const loadConfigs = async () => {
    try {
      // Charger config Omniroute
      const omniRaw = await AsyncStorage.getItem(OMNIROUTE_CONFIG_KEY);
      if (omniRaw) {
        setOmniroute(JSON.parse(omniRaw));
      }

      // Charger config Telegram
      const tgRaw = await AsyncStorage.getItem(TELEGRAM_CONFIG_KEY);
      if (tgRaw) {
        setTelegram(JSON.parse(tgRaw));
      }

      // Charger config API
      const apiConf = await getAPIConfig();
      setApiConfig(apiConf);
    } catch (error) {
      console.error('Erreur chargement configs:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      // Sauvegarder Omniroute
      await AsyncStorage.setItem(OMNIROUTE_CONFIG_KEY, JSON.stringify(omniroute));

      // Sauvegarder Telegram
      await AsyncStorage.setItem(TELEGRAM_CONFIG_KEY, JSON.stringify(telegram));

      // Sauvegarder API config
      if (apiConfig) {
        await saveAPIConfig(apiConfig);
      }

      Alert.alert('✅ Sauvegardé', 'Configuration enregistrée avec succès');
    } catch (error) {
      Alert.alert('❌ Erreur', 'Impossible de sauvegarder la configuration');
    } finally {
      setSaving(false);
    }
  };

  const extraProviders = omniroute.extraProviders ?? [];

  const updateExtraProvider = (id: string, patch: Partial<LlmProvider>) => {
    setOmniroute({
      ...omniroute,
      extraProviders: extraProviders.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  };

  const handleAddProvider = () => {
    setOmniroute({
      ...omniroute,
      extraProviders: [
        ...extraProviders,
        {
          id: `provider-${Date.now()}`,
          name: `Fournisseur ${extraProviders.length + 2}`,
          endpoint: '',
          apiKey: '',
          models: '',
          enabled: true,
        },
      ],
    });
  };

  const handleRemoveProvider = (id: string) => {
    setOmniroute({ ...omniroute, extraProviders: extraProviders.filter((p) => p.id !== id) });
  };

  const handleTestProvider = async (provider: LlmProvider) => {
    setTestingProviderId(provider.id);
    try {
      Alert.alert(provider.name, describeCheck(await checkProvider(provider)));
    } finally {
      setTestingProviderId(null);
    }
  };

  /** Teste chaque fournisseur (sans consommer de crédit) et affiche le
   * classement de rotation mesuré sur les vrais appels. */
  const handleTestAllProviders = async () => {
    setTestingAllProviders(true);
    try {
      const config = { ...omniroute, availableModels: [] };
      const checks = await checkAllProviders(config);
      const leaderboard = (await getRouteLeaderboard(config)).slice(0, 8);
      const lines = [
        checks.length > 0 ? checks.map(describeCheck).join('\n') : 'Aucun fournisseur renseigné.',
        '',
        'Classement de rotation (vrais appels) :',
        ...(leaderboard.length > 0
          ? leaderboard.map(
              (r, i) =>
                `${i + 1}. ${r.label} — ${r.ok} ok / ${r.fail} échec(s)` +
                (r.avgMs != null ? `, ${(r.avgMs / 1000).toFixed(1)} s` : ', jamais mesuré') +
                (r.coolingDown ? ' (en pause 10 min)' : '')
            )
          : ['Aucun modèle configuré.']),
      ];
      // Après le test, choix direct des modèles d'un fournisseur qui répond
      // (Android affiche au plus 3 boutons dans une alerte).
      const providerIds = [
        ...(omniroute.endpoint?.trim() ? [{ id: 'primary', name: 'Principal' }] : []),
        ...(omniroute.extraProviders ?? []).filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name })),
      ];
      const responding = providerIds.filter((p) => checks.some((c) => c.name === p.name && c.ok)).slice(0, 2);
      Alert.alert('Fournisseurs IA', lines.join('\n'), [
        ...responding.map((p) => ({
          text: `Modèles : ${p.name}`,
          onPress: () => { void handleOpenModelPicker(p.id); },
        })),
        { text: 'Fermer', style: 'cancel' as const },
      ]);
    } finally {
      setTestingAllProviders(false);
    }
  };

  const handleTestOmniroute = async () => {
    setTesting(true);
    try {
      // execution_status=ready : filtre reconnu par FreeLLMAPI (ignoré sans
      // risque par un autre serveur OpenAI-compatible) — ne renvoie que les
      // modèles RÉELLEMENT utilisables maintenant (clé provider valide, quota
      // non épuisé), pas tout le catalogue dont une bonne partie peut être en
      // "circuit breaker" ou sans clé configurée. Compter le catalogue entier
      // ici afficherait un nombre flatteur mais trompeur.
      const response = await fetch(`${omniroute.endpoint}/models?execution_status=ready`, {
        headers: omniroute.apiKey ? { 'Authorization': `Bearer ${omniroute.apiKey}` } : {},
        timeout: 10000
      } as any);

      if (response.ok) {
        const data = await response.json();
        Alert.alert('✅ Omniroute OK', `Connexion réussie. ${data.data?.length || 0} modèles RÉELLEMENT utilisables maintenant.`);
      } else {
        Alert.alert('⚠️ Erreur', `HTTP ${response.status}: ${response.statusText}`);
      }
    } catch (error: any) {
      Alert.alert('❌ Échec', error.message || 'Impossible de joindre Omniroute');
    } finally {
      setTesting(false);
    }
  };

  /**
   * Charge la liste des agents RÉELLEMENT utilisables maintenant (endpoint
   * OpenAI-compatible GET /models, filtré par execution_status=ready côté
   * FreeLLMAPI) et ouvre le sélecteur à cocher, pour éviter de devoir taper à
   * la main les 1000+ noms de modèles — et surtout pour ne jamais proposer un
   * modèle dont la clé provider manque ou dont le quota est épuisé : avant ce
   * filtre, le picker affichait tout le catalogue sans distinction, et des
   * modèles cochés échouaient en boucle avec "circuit breaker open" dès le
   * premier tour réel, invisibles tant qu'on ne lisait pas le diagnostic du
   * scan en détail.
   */
  const handleOpenModelPicker = async (target: string = 'primary') => {
    const extra = (omniroute.extraProviders ?? []).find((p) => p.id === target);
    const endpoint = (extra ? extra.endpoint : omniroute.endpoint).trim().replace(/\/+$/, '');
    const apiKey = extra ? extra.apiKey : omniroute.apiKey;
    const currentModels = extra ? extra.models : omniroute.selectedModel;
    const providerName = extra ? extra.name : 'Fournisseur principal';

    if (!endpoint) {
      Alert.alert('Endpoint manquant', `Renseigne d'abord l'endpoint de ${providerName}.`);
      return;
    }

    setLoadingModels(true);
    try {
      const response = await fetch(`${endpoint}/models?execution_status=ready`, {
        headers: apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {},
        timeout: 15000
      } as any);

      if (!response.ok) {
        Alert.alert('⚠️ Erreur', `${providerName} : HTTP ${response.status} ${response.statusText}`);
        return;
      }

      const data = await response.json();
      const ids: string[] = (data.data || data.models || [])
        .map((m: any) => (typeof m === 'string' ? m : m.id || m.name))
        .filter(Boolean)
        // Claude/Anthropic jamais proposé : consommerait les crédits Anthropic
        // personnels de l'utilisateur.
        .filter((id: string) => !/claude|anthropic/i.test(id))
        .sort();

      if (ids.length === 0) {
        Alert.alert(
          '⚠️ Aucun modèle prêt',
          `${providerName} n'a renvoyé aucun modèle utilisable maintenant (hors Claude/Anthropic, exclu) : ` +
            'aucune clé fournisseur configurée côté serveur, ou quotas gratuits épuisés.'
        );
        return;
      }

      // Test réel de chaque modèle : seuls ceux qui répondent sont proposés.
      // Les déjà sélectionnés et les mieux mesurés passent en premier si la
      // liste dépasse le plafond de test.
      const stats = await getModelStatsForEndpoint(endpoint);
      const current = new Set(currentModels.split(/[,\n]/).map((m) => m.trim()).filter(Boolean));
      const prioritized = [...ids].sort((a, b) => {
        const rank = (m: string) => (current.has(m) ? 2 : 0) + ((stats[m]?.ok ?? 0) > 0 ? 1 : 0);
        return rank(b) - rank(a);
      });
      setProbeProgress({ target, done: 0, total: Math.min(prioritized.length, PROBE_MAX_MODELS) });
      const responding = await probeModels({ name: providerName, endpoint, apiKey }, prioritized, (done, total) =>
        setProbeProgress({ target, done, total })
      );

      if (responding.length === 0) {
        Alert.alert(
          '⚠️ Aucun modèle ne répond',
          `${providerName} liste ${ids.length} modèle(s), mais aucun n'a répondu au test. ` +
            'Vérifie les clés des fournisseurs côté serveur et que le serveur tourne bien.'
        );
        return;
      }
      if (ids.length > PROBE_MAX_MODELS) {
        Alert.alert(
          'Liste limitée',
          `${ids.length} modèles listés : seuls ${PROBE_MAX_MODELS} ont été testés (tes modèles actuels et les mieux mesurés d'abord).`
        );
      }

      setPickerStats(await getModelStatsForEndpoint(endpoint));
      setPickerLatency(Object.fromEntries(responding.map((r) => [r.model, r.latencyMs])));
      setPickerWeb(Object.fromEntries(responding.map((r) => [r.model, r.web])));
      setPickerTarget(target);
      setAvailableModels(responding.map((r) => r.model));
      setPendingSelection(new Set(responding.map((r) => r.model).filter((m) => current.has(m))));
      setModelSearch('');
      setModelPickerVisible(true);
    } catch (error: any) {
      Alert.alert('❌ Échec', `${providerName} : ${error.message || 'impossible de charger la liste des modèles'}`);
    } finally {
      setLoadingModels(false);
      setProbeProgress(null);
    }
  };

  const toggleModelSelection = (modelId: string) => {
    setPendingSelection((prev) => {
      const next = new Set(prev);
      if (next.has(modelId)) {
        next.delete(modelId);
      } else {
        next.add(modelId);
      }
      return next;
    });
  };

  /**
   * Valide la sélection d'agents ET la sauvegarde immédiatement (AsyncStorage),
   * pour qu'elle reste active telle quelle jusqu'à ce que l'utilisateur la
   * change lui-même — sans dépendre du bouton "Sauvegarder" plus bas dans
   * l'écran, qui pourrait ne jamais être pressé après avoir quitté le picker.
   */
  const handleApplyModelSelection = async () => {
    const models = Array.from(pendingSelection).join(', ');
    const updated =
      pickerTarget === 'primary'
        ? { ...omniroute, selectedModel: models }
        : {
            ...omniroute,
            extraProviders: (omniroute.extraProviders ?? []).map((p) =>
              p.id === pickerTarget ? { ...p, models } : p
            ),
          };
    setOmniroute(updated);
    setModelPickerVisible(false);
    try {
      await AsyncStorage.setItem(OMNIROUTE_CONFIG_KEY, JSON.stringify(updated));
    } catch (error) {
      console.error('Erreur sauvegarde sélection agents Omniroute:', error);
    }
  };

  /** Sélectionne tous les agents actuellement affichés (respecte la recherche en cours). */
  const handleSelectAllFiltered = () => {
    setPendingSelection((prev) => new Set([...prev, ...filteredModels]));
  };

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return availableModels.filter((m) => {
      if (scrapingFilterActive && !SCRAPING_KEYWORDS.test(m)) return false;
      if (q && !m.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [availableModels, modelSearch, scrapingFilterActive]);

  /**
   * Teste le bot avec la config ACTUELLEMENT saisie (pas encore forcément
   * sauvegardée) : sauvegarde d'abord silencieusement, puis envoie un
   * message de test, pour que "Tester" fonctionne dès la première saisie
   * sans obliger à appuyer sur "Sauvegarder" avant.
   */
  const handleTestTelegram = async () => {
    if (!telegram.botToken.trim() || !telegram.chatId.trim()) {
      Alert.alert('⚠️ Champs manquants', 'Renseigne le token du bot et le chat_id avant de tester.');
      return;
    }

    setTestingTelegram(true);
    try {
      const configToTest = { ...telegram, enabled: true };
      await AsyncStorage.setItem(TELEGRAM_CONFIG_KEY, JSON.stringify(configToTest));
      setTelegram(configToTest);
      const sent = await sendTelegramMessage('✅ APP adlane — test de connexion Telegram réussi.');
      if (sent) {
        Alert.alert('✅ Envoyé', 'Vérifie ton chat Telegram : le message de test devrait être arrivé.');
      } else {
        Alert.alert('❌ Échec', "Le message n'est pas parti (token/chat_id invalide, ou Telegram injoignable). Vérifie le token et le chat_id.");
      }
    } catch (error: any) {
      Alert.alert('❌ Échec', error.message || "Impossible d'envoyer le message de test");
    } finally {
      setTestingTelegram(false);
    }
  };

  /**
   * Renvoie le calendrier de la trêve internationale MAINTENANT, sans
   * attendre le prochain tour ni la déduplication "une fois par fenêtre" —
   * utile pour vérifier tout de suite que l'envoi automatique fonctionne
   * (ou pour le déclencher manuellement si le tour automatique a échoué).
   */
  const handleSendInternationalBreakCalendar = async () => {
    setTestingTelegram(true);
    try {
      const sent = await sendInternationalBreakCalendarNow();
      if (sent) {
        Alert.alert('✅ Envoyé', 'Le calendrier de la trêve internationale a été envoyé sur Telegram.');
      } else {
        Alert.alert('❌ Échec', "L'envoi a échoué (Telegram non configuré/injoignable, ou calendrier vide). Vérifie d'abord le token/chat_id ci-dessus.");
      }
    } catch (error: any) {
      Alert.alert('❌ Échec', error.message || "Impossible d'envoyer le calendrier");
    } finally {
      setTestingTelegram(false);
    }
  };

  const handleTestAPIFootball = async () => {
    if (!apiConfig?.apiFootball) {
      Alert.alert('⚠️ Clé manquante', 'Veuillez d\'abord configurer votre clé API-Football');
      return;
    }

    setTesting(true);
    try {
      await incrementRequestCount('apiFootball');
      const response = await fetch('https://v3.football.api-sports.io/status', {
        headers: {
          'x-rapidapi-key': apiConfig.apiFootball,
          'x-rapidapi-host': 'v3.football.api-sports.io'
        }
      });

      if (response.ok) {
        const data = await response.json();
        const account = data.response?.account;
        Alert.alert(
          '✅ API-Football OK',
          `Plan: ${account?.firstname || 'Free'}\nRequêtes restantes: ${account?.requests?.current || 'N/A'}`
        );
      } else {
        Alert.alert('⚠️ Erreur', `Clé invalide ou quota dépassé (HTTP ${response.status})`);
      }
    } catch (error: any) {
      Alert.alert('❌ Échec', error.message || 'Impossible de joindre API-Football');
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color="#F5B83D" />
          <Text style={styles.loadingText}>Chargement configuration...</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <Hero title="Paramètres" />
      <ScrollView contentContainerStyle={styles.scrollContent}>

        {/* Bouton Gestion Avancée des API */}
        <TouchableOpacity
          style={styles.apiManagementButton}
          onPress={() => navigation.navigate('APIManagement')}
        >
          <View style={styles.apiManagementLeft}>
            <Ionicons name="server" size={28} color="#7BD88F" />
            <View style={{ flex: 1 }}>
              <Text style={styles.apiManagementTitle}>🌐 Gestion des API</Text>
              <Text style={styles.apiManagementSubtitle}>
                20+ sources disponibles • Fixtures, Cotes, Stats xG, Live, IA, Scouting
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={24} color="#F5B83D" />
        </TouchableOpacity>

        {/* Bouton de sauvegarde des données sur GitHub */}
        <TouchableOpacity
          style={styles.gitSyncButton}
          onPress={() => navigation.navigate('GitSync')}
        >
          <View style={styles.apiManagementLeft}>
            <Ionicons name="git-branch" size={28} color="#FF9F5A" />
            <View style={{ flex: 1 }}>
              <Text style={styles.apiManagementTitle}>🔄 Sauvegarde GitHub</Text>
              <Text style={styles.apiManagementSubtitle}>
                Copie locale vers GitHub toutes les 20 min • Données conservées sur le téléphone
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={24} color="#F5B83D" />
        </TouchableOpacity>

        {/* Section Omniroute */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="flask" size={24} color="#F5B83D" />
            <Text style={styles.sectionTitle}>Fournisseur IA principal (FreeLLMAPI / Omniroute)</Text>
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>Endpoint</Text>
            <TextInput
              style={styles.input}
              value={omniroute.endpoint}
              onChangeText={(text) => setOmniroute({ ...omniroute, endpoint: text })}
              placeholder="https://api.omniroute.io"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>Clé API (optionnel)</Text>
            <TextInput
              style={styles.input}
              value={omniroute.apiKey}
              onChangeText={(text) => setOmniroute({ ...omniroute, apiKey: text })}
              placeholder="sk-..."
              placeholderTextColor="#8C8376"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>Modèles actifs (séparés par une virgule)</Text>
            <TextInput
              style={styles.input}
              value={omniroute.selectedModel}
              onChangeText={(text) => setOmniroute({ ...omniroute, selectedModel: text })}
              placeholder="Utilise le bouton ci-dessous pour choisir tes agents"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              multiline
            />
            <Text style={styles.fieldHint}>
              Rotation automatique : chaque appel réel mesure la vitesse et la fiabilité de chaque modèle, tous fournisseurs confondus. Les appels tournent entre les 3 meilleurs (pour répartir les quotas gratuits), puis retombent sur les suivants. Un modèle qui échoue 3 fois d'affilée est mis en pause 10 minutes. Claude/Anthropic est toujours exclu.
            </Text>
          </View>

          <TouchableOpacity
            style={[styles.testButton, styles.testButtonPurple, loadingModels && styles.testButtonDisabled]}
            onPress={() => handleOpenModelPicker('primary')}
            disabled={loadingModels}
          >
            {probeProgress?.target === 'primary' ? (
              <Text style={styles.testButtonText}>Test des modèles {probeProgress.done}/{probeProgress.total}…</Text>
            ) : loadingModels ? (
              <ActivityIndicator color="#141210" size="small" />
            ) : (
              <>
                <Ionicons name="list" size={18} color="#141210" />
                <Text style={styles.testButtonText}>Choisir dans la liste (modèles qui répondent)</Text>
              </>
            )}
          </TouchableOpacity>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Activer Omniroute</Text>
            <Switch
              value={omniroute.enabled}
              onValueChange={(value) => setOmniroute({ ...omniroute, enabled: value })}
              trackColor={{ false: '#3A352D', true: '#F5B83D' }}
              thumbColor={omniroute.enabled ? '#ffffff' : '#F5EFE6'}
            />
          </View>
          <Text style={styles.fieldHint}>
            Ce bouton est indicatif : dès qu'un endpoint et au moins un agent sont renseignés
            ci-dessus, Omniroute sert automatiquement de secours si Gemini est absent ou en échec —
            même si ce bouton reste désactivé. Pour couper totalement le secours, vide le champ endpoint.
          </Text>

          <TouchableOpacity
            style={[styles.testButton, testing && styles.testButtonDisabled]}
            onPress={handleTestOmniroute}
            disabled={testing}
          >
            {testing ? (
              <ActivityIndicator color="#141210" size="small" />
            ) : (
              <>
                <Ionicons name="checkmark-circle-outline" size={18} color="#141210" />
                <Text style={styles.testButtonText}>Tester la connexion</Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {/* Fournisseurs IA supplémentaires */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="git-network" size={24} color="#B9A4FF" />
            <Text style={styles.sectionTitle}>Fournisseurs IA supplémentaires</Text>
          </View>
          <Text style={styles.fieldHint}>
            Tout serveur compatible OpenAI (FreeLLMAPI, Omniroute, OpenRouter, Groq, Mistral…) : endpoint
            terminé par /v1, clé, et modèles séparés par une virgule. Ils entrent dans la même rotation
            que le fournisseur principal. Pense à Sauvegarder en bas de l'écran.
          </Text>

          {extraProviders.map((provider) => (
            <View key={provider.id} style={styles.providerCard}>
              <View style={styles.switchRow}>
                <TextInput
                  style={[styles.input, styles.providerNameInput]}
                  value={provider.name}
                  onChangeText={(text) => updateExtraProvider(provider.id, { name: text })}
                  placeholder="Nom (ex. FreeLLMAPI 2)"
                  placeholderTextColor="#8C8376"
                />
                <Switch
                  value={provider.enabled}
                  onValueChange={(value) => updateExtraProvider(provider.id, { enabled: value })}
                  trackColor={{ false: '#3A352D', true: '#B9A4FF' }}
                  thumbColor={provider.enabled ? '#ffffff' : '#F5EFE6'}
                />
              </View>
              <TextInput
                style={styles.input}
                value={provider.endpoint}
                onChangeText={(text) => updateExtraProvider(provider.id, { endpoint: text })}
                placeholder="http://localhost:3001/v1"
                placeholderTextColor="#8C8376"
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TextInput
                style={styles.input}
                value={provider.apiKey}
                onChangeText={(text) => updateExtraProvider(provider.id, { apiKey: text })}
                placeholder="Clé API"
                placeholderTextColor="#8C8376"
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TextInput
                style={styles.input}
                value={provider.models}
                onChangeText={(text) => updateExtraProvider(provider.id, { models: text })}
                placeholder="modèle-1, modèle-2"
                placeholderTextColor="#8C8376"
                autoCapitalize="none"
                autoCorrect={false}
                multiline
              />
              <TouchableOpacity
                style={[styles.testButton, styles.testButtonPurple, styles.providerActionButton, loadingModels && styles.testButtonDisabled]}
                onPress={() => handleOpenModelPicker(provider.id)}
                disabled={loadingModels}
              >
                {probeProgress?.target === provider.id ? (
                  <Text style={styles.testButtonText}>Test des modèles {probeProgress.done}/{probeProgress.total}…</Text>
                ) : (
                  <>
                    <Ionicons name="list" size={18} color="#141210" />
                    <Text style={styles.testButtonText}>Choisir dans la liste (modèles qui répondent)</Text>
                  </>
                )}
              </TouchableOpacity>
              <View style={styles.providerActions}>
                <TouchableOpacity
                  style={[styles.testButton, styles.providerActionButton]}
                  onPress={() => handleTestProvider(provider)}
                  disabled={testingProviderId === provider.id}
                >
                  {testingProviderId === provider.id ? (
                    <ActivityIndicator color="#141210" size="small" />
                  ) : (
                    <Text style={styles.testButtonText}>Tester</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.testButton, styles.providerActionButton, styles.providerRemoveButton]}
                  onPress={() => handleRemoveProvider(provider.id)}
                >
                  <Text style={styles.testButtonText}>Supprimer</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}

          <TouchableOpacity style={[styles.testButton, styles.testButtonPurple]} onPress={handleAddProvider}>
            <Ionicons name="add-circle-outline" size={18} color="#141210" />
            <Text style={styles.testButtonText}>Ajouter un fournisseur</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.testButton, testingAllProviders && styles.testButtonDisabled]}
            onPress={handleTestAllProviders}
            disabled={testingAllProviders}
          >
            {testingAllProviders ? (
              <ActivityIndicator color="#141210" size="small" />
            ) : (
              <>
                <Ionicons name="pulse" size={18} color="#141210" />
                <Text style={styles.testButtonText}>Tester tous les fournisseurs + classement</Text>
              </>
            )}
          </TouchableOpacity>
          <Text style={styles.fieldHint}>
            Groq, OpenRouter et Cerebras (Paramètres → Sauvegarde & IA) entrent aussi dans la rotation dès
            qu'une clé y est renseignée.
          </Text>
        </View>

        {/* Section Telegram */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="paper-plane" size={24} color="#7CC4F2" />
            <Text style={styles.sectionTitle}>Notifications Telegram</Text>
          </View>

          <Text style={styles.fieldHint}>
            Reçois chaque opportunité détectée (paris en direct) directement dans un chat Telegram,
            en plus de la notification du téléphone. 1) Crée un bot via @BotFather sur Telegram
            (commande /newbot) et récupère son token. 2) Envoie-lui un message, puis ouvre
            https://api.telegram.org/bot{'<TON_TOKEN>'}/getUpdates dans un navigateur pour lire ton
            chat_id dans la réponse.
          </Text>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>Token du bot</Text>
            <TextInput
              style={styles.input}
              value={telegram.botToken}
              onChangeText={(text) => setTelegram({ ...telegram, botToken: text })}
              placeholder="123456789:AAExxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              placeholderTextColor="#8C8376"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <Text style={styles.label}>Chat ID</Text>
            <TextInput
              style={styles.input}
              value={telegram.chatId}
              onChangeText={(text) => setTelegram({ ...telegram, chatId: text })}
              placeholder="ex: 123456789"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="numbers-and-punctuation"
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Activer les alertes Telegram</Text>
            <Switch
              value={telegram.enabled}
              onValueChange={(value) => setTelegram({ ...telegram, enabled: value })}
              trackColor={{ false: '#3A352D', true: '#7CC4F2' }}
              thumbColor={telegram.enabled ? '#ffffff' : '#F5EFE6'}
            />
          </View>

          <TouchableOpacity
            style={[styles.testButton, styles.testButtonBlueSky, testingTelegram && styles.testButtonDisabled]}
            onPress={handleTestTelegram}
            disabled={testingTelegram}
          >
            {testingTelegram ? (
              <ActivityIndicator color="#141210" size="small" />
            ) : (
              <>
                <Ionicons name="send" size={18} color="#141210" />
                <Text style={styles.testButtonText}>Envoyer un message de test</Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.testButton, styles.testButtonPurple, testingTelegram && styles.testButtonDisabled]}
            onPress={handleSendInternationalBreakCalendar}
            disabled={testingTelegram}
          >
            {testingTelegram ? (
              <ActivityIndicator color="#141210" size="small" />
            ) : (
              <>
                <Ionicons name="calendar" size={18} color="#141210" />
                <Text style={styles.testButtonText}>Renvoyer le calendrier de la trêve internationale</Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {/* Section API Football */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="football" size={24} color="#7BD88F" />
            <Text style={styles.sectionTitle}>API Football</Text>
          </View>

          <View style={styles.inputGroup}>
            <View style={styles.labelRow}>
              <Text style={styles.label}>API-Football (RapidAPI) ⭐</Text>
              <TouchableOpacity onPress={() => Alert.alert('ℹ️ Info', 'Source principale recommandée.\n100 requêtes/jour gratuites.\n\nInscription: rapidapi.com/api-sports/api/api-football')}>
                <Ionicons name="information-circle-outline" size={18} color="#F5B83D" />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.input}
              value={apiConfig?.apiFootball || ''}
              onChangeText={(text) => setApiConfig({ ...apiConfig!, apiFootball: text })}
              placeholder="Votre clé RapidAPI"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <View style={styles.labelRow}>
              <Text style={styles.label}>TheOddsAPI</Text>
              <TouchableOpacity onPress={() => Alert.alert('ℹ️ Info', 'Spécialisé cotes temps réel.\n$30/mois (10k requêtes)\n\nInscription: the-odds-api.com')}>
                <Ionicons name="information-circle-outline" size={18} color="#F5B83D" />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.input}
              value={apiConfig?.theOddsApi || ''}
              onChangeText={(text) => setApiConfig({ ...apiConfig!, theOddsApi: text })}
              placeholder="Clé TheOddsAPI (optionnel)"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <View style={styles.labelRow}>
              <Text style={styles.label}>Football-Data.org</Text>
              <TouchableOpacity onPress={() => Alert.alert('ℹ️ Info', 'Gratuit (10 req/min).\nTop 5 ligues européennes.\n\nInscription: football-data.org/client/register')}>
                <Ionicons name="information-circle-outline" size={18} color="#F5B83D" />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.input}
              value={apiConfig?.footballData || ''}
              onChangeText={(text) => setApiConfig({ ...apiConfig!, footballData: text })}
              placeholder="Clé Football-Data (optionnel)"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <View style={styles.labelRow}>
              <Text style={styles.label}>Sportmonks</Text>
              <TouchableOpacity onPress={() => Alert.alert('ℹ️ Info', 'API complète pro.\n$40/mois (Classic)\n\nInscription: sportmonks.com/register')}>
                <Ionicons name="information-circle-outline" size={18} color="#F5B83D" />
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.input}
              value={apiConfig?.sportmonks || ''}
              onChangeText={(text) => setApiConfig({ ...apiConfig!, sportmonks: text })}
              placeholder="Clé Sportmonks (optionnel)"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.inputGroup}>
            <View style={styles.labelRow}>
              <Text style={styles.label}>AllSportsApi (source live de secours)</Text>
            </View>
            <TextInput
              style={styles.input}
              value={apiConfig?.allSports || ''}
              onChangeText={(text) => setApiConfig({ ...apiConfig!, allSports: text })}
              placeholder="Clé AllSportsApi (optionnel)"
              placeholderTextColor="#8C8376"
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Fallback automatique</Text>
            <Switch
              value={apiConfig?.fallbackEnabled ?? true}
              onValueChange={(value) => setApiConfig({ ...apiConfig!, fallbackEnabled: value })}
              trackColor={{ false: '#3A352D', true: '#7BD88F' }}
              thumbColor={apiConfig?.fallbackEnabled ? '#ffffff' : '#F5EFE6'}
            />
          </View>

          <TouchableOpacity
            style={[styles.testButton, styles.testButtonGreen, testing && styles.testButtonDisabled]}
            onPress={handleTestAPIFootball}
            disabled={testing}
          >
            {testing ? (
              <ActivityIndicator color="#141210" size="small" />
            ) : (
              <>
                <Ionicons name="checkmark-circle-outline" size={18} color="#141210" />
                <Text style={styles.testButtonText}>Tester API-Football</Text>
              </>
            )}
          </TouchableOpacity>
        </View>

        {/* Section Informations */}
        <View style={styles.section}>
          <View style={styles.sectionHeader}>
            <Ionicons name="help-circle" size={24} color="#FF9F5A" />
            <Text style={styles.sectionTitle}>Aide</Text>
          </View>

          <View style={styles.infoBox}>
            <Text style={styles.infoText}>
              <Text style={styles.infoBold}>Configuration minimale :</Text>{'\n'}
              • API-Football gratuite (100 req/jour){'\n'}
              • Suffit pour tester l'app{'\n\n'}

              <Text style={styles.infoBold}>Configuration optimale :</Text>{'\n'}
              • API-Football Pro ($10/mois){'\n'}
              • TheOddsAPI ($30/mois){'\n'}
              • Cotes temps réel + fallback{'\n\n'}

              <Text style={styles.infoBold}>Sécurité :</Text>{'\n'}
              • Clés stockées localement uniquement{'\n'}
              • Jamais envoyées à des tiers{'\n'}
              • Chiffrées au repos sur Android
            </Text>
          </View>

          <TouchableOpacity
            style={styles.linkButton}
            onPress={() => Alert.alert('📖 Documentation', 'Consultez API-INTEGRATION-GUIDE.md dans le projet pour la liste complète des API disponibles et leurs tarifs.')}
          >
            <Ionicons name="document-text-outline" size={18} color="#F5B83D" />
            <Text style={styles.linkButtonText}>Voir le guide complet des API</Text>
          </TouchableOpacity>
        </View>

        {/* Bouton Sauvegarder */}
        <TouchableOpacity
          style={[styles.saveButton, saving && styles.saveButtonDisabled]}
          onPress={handleSave}
          disabled={saving}
        >
          {saving ? (
            <ActivityIndicator color="#141210" size="small" />
          ) : (
            <>
              <Ionicons name="save" size={20} color="#141210" />
              <Text style={styles.saveButtonText}>Sauvegarder la configuration</Text>
            </>
          )}
        </TouchableOpacity>

      </ScrollView>

      <Modal
        visible={modelPickerVisible}
        animationType="slide"
        onRequestClose={() => setModelPickerVisible(false)}
      >
        <SafeAreaView style={styles.modalContainer}>
          <View style={styles.modalHeader}>
            <Text style={styles.modalTitle}>
              Modèles — {pickerTarget === 'primary' ? 'Principal' : (omniroute.extraProviders ?? []).find((p) => p.id === pickerTarget)?.name ?? 'Fournisseur'} ({pendingSelection.size} sélectionné{pendingSelection.size > 1 ? 's' : ''} / {availableModels.length})
            </Text>
            <TouchableOpacity onPress={() => setModelPickerVisible(false)}>
              <Ionicons name="close" size={26} color="#F5EFE6" />
            </TouchableOpacity>
          </View>

          <TextInput
            style={[styles.input, styles.modalSearchInput]}
            value={modelSearch}
            onChangeText={setModelSearch}
            placeholder="Rechercher un agent (ex: gpt, gemini, deepseek...)"
            placeholderTextColor="#8C8376"
            autoCapitalize="none"
            autoCorrect={false}
          />

          <TouchableOpacity
            style={[styles.scrapingFilterChip, scrapingFilterActive && styles.scrapingFilterChipActive]}
            onPress={() => setScrapingFilterActive((prev) => !prev)}
          >
            <Ionicons name="globe-outline" size={16} color={scrapingFilterActive ? '#ffffff' : '#A39A8C'} />
            <Text style={[styles.scrapingFilterChipText, scrapingFilterActive && styles.scrapingFilterChipTextActive]}>
              Agents de scraping / recherche web uniquement
            </Text>
          </TouchableOpacity>

          <FlatList
            data={filteredModels}
            keyExtractor={(item) => item}
            style={styles.modalList}
            renderItem={({ item }) => {
              const checked = pendingSelection.has(item);
              return (
                <TouchableOpacity
                  style={styles.modelRow}
                  onPress={() => toggleModelSelection(item)}
                >
                  <Ionicons
                    name={checked ? 'checkbox' : 'square-outline'}
                    size={22}
                    color={checked ? '#F5B83D' : '#8C8376'}
                  />
                  <View style={styles.modelRowBody}>
                    <Text style={styles.modelRowText}>{item}</Text>
                    {pickerLatency[item] != null && (
                      <Text style={styles.modelRowStats}>
                        Répond en {(pickerLatency[item] / 1000).toFixed(1)} s au test
                        {pickerWeb[item] ? ' · 🌐 accès internet vérifié' : ' · sans accès internet'}
                      </Text>
                    )}
                    {pickerStats[item] && (
                      <Text style={styles.modelRowStats}>
                        {pickerStats[item].ok} ok / {pickerStats[item].fail} échec(s)
                        {pickerStats[item].avgMs != null ? ` · ${(pickerStats[item].avgMs! / 1000).toFixed(1)} s` : ''}
                      </Text>
                    )}
                  </View>
                </TouchableOpacity>
              );
            }}
            ListEmptyComponent={
              <Text style={styles.modalEmptyText}>Aucun agent ne correspond à cette recherche.</Text>
            }
          />

          <View style={styles.modalFooter}>
            <TouchableOpacity
              style={styles.modalClearButton}
              onPress={handleSelectAllFiltered}
            >
              <Text style={styles.modalClearButtonText}>
                Tout sélectionner{modelSearch.trim() ? ' (filtré)' : ''}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.modalClearButton}
              onPress={() => setPendingSelection(new Set())}
            >
              <Text style={styles.modalClearButtonText}>Tout désélectionner</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.modalApplyButton}
            onPress={handleApplyModelSelection}
          >
            <Ionicons name="checkmark" size={18} color="#141210" />
            <Text style={styles.testButtonText}>Valider la sélection</Text>
          </TouchableOpacity>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#141210',
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    fontSize: 14,
    color: '#A39A8C',
    marginTop: 12,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  apiManagementButton: {
    minHeight: 48,
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 2,
    borderColor: '#7BD88F',
  },
  gitSyncButton: {
    minHeight: 48,
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 2,
    borderColor: '#FF9F5A',
  },
  apiManagementLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  apiManagementTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#F5EFE6',
    marginBottom: 4,
  },
  apiManagementSubtitle: {
    fontSize: 12,
    color: '#A39A8C',
    lineHeight: 16,
  },
  section: {
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#3A352D',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
    gap: 10,
  },
  sectionTitle: {
    flexShrink: 1,
    fontSize: 18,
    fontWeight: 'bold',
    color: '#F5EFE6',
  },
  inputGroup: {
    marginBottom: 16,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#D9D2C6',
    marginBottom: 8,
  },
  fieldHint: {
    fontSize: 12,
    color: '#8C8376',
    marginTop: 6,
    lineHeight: 16,
  },
  input: {
    backgroundColor: '#141210',
    borderWidth: 1,
    borderColor: '#3A352D',
    borderRadius: 8,
    padding: 12,
    fontSize: 14,
    color: '#F5EFE6',
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#3A352D',
    marginTop: 8,
  },
  switchLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#D9D2C6',
  },
  testButton: {
    minHeight: 48,
    backgroundColor: '#F5B83D',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    borderRadius: 8,
    marginTop: 12,
    gap: 8,
  },
  testButtonGreen: {
    backgroundColor: '#7BD88F',
  },
  testButtonPurple: {
    backgroundColor: '#B9A4FF',
  },
  modelRowBody: {
    flex: 1,
  },
  modelRowStats: {
    color: '#A39A8C',
    fontSize: 12,
    marginTop: 2,
  },
  providerCard: {
    borderWidth: 1,
    borderColor: '#3A352D',
    borderRadius: 10,
    padding: 10,
    marginTop: 12,
    gap: 8,
  },
  providerNameInput: {
    flex: 1,
    marginRight: 10,
  },
  providerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  providerActionButton: {
    minHeight: 48,
    flex: 1,
    marginTop: 0,
  },
  providerRemoveButton: {
    minHeight: 48,
    backgroundColor: '#F58A7E',
  },
  testButtonBlueSky: {
    backgroundColor: '#7CC4F2',
  },
  testButtonDisabled: {
    opacity: 0.6,
  },
  testButtonText: {
    color: '#141210',
    fontSize: 14,
    fontWeight: 'bold',
  },
  infoBox: {
    backgroundColor: '#141210',
    borderRadius: 8,
    padding: 14,
    borderWidth: 1,
    borderColor: '#3A352D',
  },
  infoText: {
    fontSize: 12,
    color: '#A39A8C',
    lineHeight: 18,
  },
  infoBold: {
    fontWeight: 'bold',
    color: '#D9D2C6',
  },
  linkButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
    marginTop: 12,
    gap: 8,
  },
  linkButtonText: {
    color: '#F5B83D',
    fontSize: 13,
    fontWeight: '600',
  },
  saveButton: {
    minHeight: 48,
    backgroundColor: '#7BD88F',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    borderRadius: 12,
    gap: 10,
  },
  saveButtonDisabled: {
    opacity: 0.6,
  },
  saveButtonText: {
    color: '#141210',
    fontSize: 16,
    fontWeight: 'bold',
  },
  modalContainer: {
    flex: 1,
    backgroundColor: '#141210',
    padding: 16,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#F5EFE6',
    flex: 1,
    marginRight: 12,
  },
  modalSearchInput: {
    marginBottom: 12,
  },
  scrapingFilterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#3A352D',
    marginBottom: 12,
  },
  scrapingFilterChipActive: {
    backgroundColor: '#F5B83D',
    borderColor: '#F5B83D',
  },
  scrapingFilterChipText: {
    color: '#A39A8C',
    fontSize: 12,
    fontWeight: '600',
  },
  scrapingFilterChipTextActive: {
    color: '#141210',
  },
  modalList: {
    flex: 1,
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 4,
    borderBottomWidth: 1,
    borderBottomColor: '#3A352D',
  },
  modelRowText: {
    color: '#F5EFE6',
    fontSize: 14,
    flex: 1,
  },
  modalEmptyText: {
    color: '#8C8376',
    textAlign: 'center',
    marginTop: 40,
    fontSize: 13,
  },
  modalFooter: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  modalClearButton: {
    minHeight: 48,
    flex: 1,
    backgroundColor: '#2E2A24',
    padding: 14,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalClearButtonText: {
    color: '#141210',
    fontSize: 14,
    fontWeight: '600',
  },
  modalApplyButton: {
    minHeight: 48,
    backgroundColor: '#F5B83D',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    borderRadius: 8,
    gap: 8,
    marginTop: 10,
  },
});
