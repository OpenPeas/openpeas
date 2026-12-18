// Open the privacy policy, terms of use, source code: on iOS use the in-app Safari page (native PPSafari),
// on Android and when the native module is absent hand it to the system browser. How the address is chosen is in legal.ts.
import { useEffect, useState } from 'react';
import { Linking, NativeModules } from 'react-native';
import { useTranslation } from 'react-i18next';
import { getServerConfig, type ServerConfig } from '../../services/api';
import { legalUrl } from './legal.ts';

export async function openInApp(url: string): Promise<void> {
  const safari = NativeModules.PPSafari as { open?: (u: string) => Promise<void> } | undefined;
  if (safari?.open) {
    try {
      await safari.open(url);
      return;
    } catch {
      // Fall back to the system browser
    }
  }
  await Linking.openURL(url).catch(() => {});
}

/** The current server config (null when it cannot be fetched, then the website address is used). Fetched again when pendingClaim changes (the server was switched). */
export function useServerConfig(dep?: unknown): ServerConfig | null {
  const [cfg, setCfg] = useState<ServerConfig | null>(null);
  useEffect(() => {
    let alive = true;
    getServerConfig()
      .then((c) => alive && setCfg(c))
      .catch(() => alive && setCfg(null));
    return () => {
      alive = false;
    };
  }, [dep]);
  return cfg;
}

/** "Terms of use" or "Privacy policy" was tapped. tag is the marker name in the translation (terms / privacy). */
export function useOpenLegal(cfg: ServerConfig | null) {
  const { i18n } = useTranslation();
  return (tag: string) => {
    const kind = tag === 'terms' ? 'terms' : 'privacy';
    openInApp(legalUrl(kind, i18n.language, cfg));
  };
}
