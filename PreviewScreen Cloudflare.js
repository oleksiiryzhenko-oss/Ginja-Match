import { useCallback, useEffect, useRef, useState } from "react";
import {
  BackHandler,
  Image,
  Linking,
  PermissionsAndroid,
  Platform,
  StyleSheet,
  View,
  Text,
  ActivityIndicator
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getMessaging, getToken } from "@react-native-firebase/messaging";
import AppsFlyer from "react-native-appsflyer";
import WebView from "react-native-webview";
import * as Updates from "expo-updates";
import { handleAppLink, hasAppReturn } from "../utils/navigationRef";
import { useApp } from "../context/AppContext";
import { SafeAreaView } from "react-native-safe-area-context";
import colors from "../utils/colors";
import { Progress } from "../components/UI";

const devKey = "HoWfhPruusPUnLZ4RTc4R9";

// Change only this address when moving the configuration to another Worker.
const CLOUDFLARE_CONFIG_URL =
  "https://app-ginja.svenssonanderstorbjorn.workers.dev/";
  

const WEB_ENTRY_KEY = "@app/web_entry_v1";
const WEB_ENTRY_SCOPE = `cloudflare-v1|${CLOUDFLARE_CONFIG_URL}`;

let attributionSnapshot = {};
let pendingAttribution = null;
let attributionStarted = false;
const attributionWaiters = new Set();

const PreviewScreen = ({ navigation }) => {

const { ready: loaded } = useApp();

  const enteredAt = useRef(Date.now());
  const webRef = useRef(null);
  const canGoBack = useRef(false);
  const fallbackStarted = useRef(false);
  const openedWeb = useRef(false);
  const webRouteConfig = useRef(null);

  const [entryUrl, setEntryUrl] = useState("");
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      const next = Math.min((Date.now() - enteredAt.current) / 6000, 1);
      setProgress(next * 100);
      if (next >= 1) clearInterval(interval);
    }, 100);

    return () => clearInterval(interval);
  }, []);

  const TIMED_OUT = Symbol("TIMED_OUT");

  const waitAtMost = (operation, duration, fallback) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(TIMED_OUT), duration);

      Promise.resolve(operation).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        () => {
          clearTimeout(timer);
          resolve(TIMED_OUT);
        },
      );
    }).then((result) => (result === TIMED_OUT ? fallback : result));

  const registerForPushNotifications = async () => {
    if (Platform.OS !== "android") return;

    if (Platform.Version >= 33) {
      const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
      const alreadyGranted = await PermissionsAndroid.check(permission);

      if (!alreadyGranted) {
        const wasRequested = await AsyncStorage.getItem(
          "@app/notification_permission_requested_v2",
        );
        if (wasRequested) return;

        const result = await PermissionsAndroid.request(permission, {
          title: "Allow notifications",
          message: "Receive important updates and reminders.",
          buttonPositive: "Allow",
        });

        await AsyncStorage.setItem(
          "@app/notification_permission_requested_v2",
          "true",
        );
        if (result !== PermissionsAndroid.RESULTS.GRANTED) return;
      }
    }

    const token = await getToken(getMessaging());

    if (token) {
      await AsyncStorage.setItem("@app/push_token", token);
    }
  };

  const normalizeAttribution = (payload, uid) => {
    let data = payload;

    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        data = {};
      }
    }

    if (data?.data && typeof data.data === "object") {
      data = data.data;
    }

    const result = {};

    if (typeof uid === "string" && uid.trim()) {
      result.af_id = uid;
    }

    for (const field of ["af_status", "media_source", "campaign"]) {
      if (typeof data?.[field] === "string" && data[field].trim()) {
        result[field] = data[field];
      }
    }

    if (result.af_status?.toLowerCase() === "non-organic")
      result.af_status = "Non-organic";
    if (result.af_status?.toLowerCase() === "organic") {
      result.af_status = "Organic";
      result.media_source = "organic";
    }

    return result;
  };

  const readAttributionUid = () =>
    waitAtMost(
      new Promise((resolve) => {
        try {
          AppsFlyer.getAppsFlyerUID((error, uid) => {
            resolve(!error && typeof uid === "string" ? uid.trim() : "");
          });
        } catch {
          resolve("");
        }
      }),
      1000,
      "",
    );

  const validAttribution = (values, uid) =>
    Boolean(
      uid &&
      values?.af_id === uid &&
      (values.af_status === "Organic" || values.af_status === "Non-organic"),
    );

  const acceptPendingAttribution = (uid) => {
    if (!pendingAttribution || !uid) return;
    const values = normalizeAttribution(pendingAttribution, uid);
    if (!validAttribution(values, uid)) return;
    pendingAttribution = null;
    attributionSnapshot = values;
    AsyncStorage.setItem("@app/attribution", JSON.stringify(values)).catch(
      () => {},
    );
    for (const notify of [...attributionWaiters]) notify(uid);
  };

  const initializeAttribution = () => {
    if (attributionStarted) return;
    attributionStarted = true;

    try {
      AppsFlyer.onInstallConversionData((payload) => {
        (async () => {
          if (payload?.status === "failure") return;
          pendingAttribution = payload;
          for (const notify of [...attributionWaiters]) notify();
          if (pendingAttribution) acceptPendingAttribution(await readAttributionUid());
        })().catch(() => {});
      });

      AppsFlyer.initSdk(
        {
          devKey,
          isDebug: false,
          onInstallConversionDataListener: true,
        },
        () => {},
        () => {},
      );
    } catch {
      attributionStarted = false;
    }
  };

  // A conversion may arrive while the screen is waiting for other startup tasks.
  const latestAttribution = (resolved) =>
    validAttribution(attributionSnapshot, resolved.af_id || attributionSnapshot.af_id)
      ? { ...attributionSnapshot }
      : resolved;

  const resolveAttribution = async () => {
    const deadline = Date.now() + 10000;
    initializeAttribution();
    let uid = await readAttributionUid();
    acceptPendingAttribution(uid);
    if (validAttribution(attributionSnapshot, uid))
      return { ...attributionSnapshot };

    let cached = null;

    return new Promise((resolve) => {
      let done = false;
      let retry;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timeout);
        clearTimeout(retry);
        attributionWaiters.delete(onSuccess);
        if (validAttribution(attributionSnapshot, uid))
          return resolve({ ...attributionSnapshot });
        if (validAttribution(cached, uid))
          return resolve(normalizeAttribution(cached, uid));
        resolve(uid ? { af_id: uid } : {});
      };
      // A matching install cache can resolve before the SDK callback.
      AsyncStorage.getItem("@app/attribution")
        .then((raw) => {
          if (raw) cached = JSON.parse(raw);
          if (!done && validAttribution(cached, uid)) finish();
        })
        .catch(() => {});
      const onSuccess = (currentUid) => {
        if (currentUid) uid = currentUid;
        else acceptPendingAttribution(uid);
        if (validAttribution(attributionSnapshot, uid) || validAttribution(cached, uid)) finish();
      };
      const retryUid = async () => {
        if (done || uid) return;
        const value = await readAttributionUid();
        if (done) return;
        if (value) {
          uid = value;
          acceptPendingAttribution(uid);
          onSuccess(uid);
        } else {
          retry = setTimeout(retryUid, 500);
        }
      };
      const timeout = setTimeout(finish, Math.max(0, deadline - Date.now()));
      attributionWaiters.add(onSuccess);
      if (!uid) retry = setTimeout(retryUid, 500);
      onSuccess(uid);
    });
  };

  const isValidWebUrl = (value) => {
    try {
      const url = new URL(value);

      return (
        url.protocol === "https:" &&
        Boolean(url.hostname) &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  };

  const fetchCloudflareConfig = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const endpoint = new URL(CLOUDFLARE_CONFIG_URL);
      // A previous country decision must never be served from a response cache.
      endpoint.searchParams.set("_ts", String(Date.now()));
      const response = await fetch(endpoint.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) return null;

      const config = await response.json();
      const url = typeof config?.url === "string" ? config.url.trim() : "";

      return {
        app_gate_enabled: config?.enabled === true,
        app_entry_url: isValidWebUrl(url) ? url : "",
        // Attribution uses buildUrl's existing default parameter mapping.
        app_handoff_config: null,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  };

  const buildUrl = (app_entry_url, attribution, app_handoff_config) => {
    try {
      let targetUrl = app_entry_url;

      if (
        app_handoff_config?.enabled &&
        typeof app_handoff_config.target_host === "string"
      ) {
        const hostUrl = new URL(`https://${app_handoff_config.target_host}/`);
        const path =
          typeof app_handoff_config.target_path === "string"
            ? app_handoff_config.target_path
            : "/";

        if (
          !isValidWebUrl(hostUrl.toString()) ||
          !path.startsWith("/") ||
          path.startsWith("//")
        ) {
          return "";
        }

        const configuredUrl = new URL(path, hostUrl);
        if (configuredUrl.origin !== hostUrl.origin) return "";

        targetUrl = configuredUrl.toString();
      }

      if (!isValidWebUrl(targetUrl)) return "";

      const url = new URL(targetUrl);
      for (const key of ["af_uid", "af_status", "media_source", "campaign"])
        url.searchParams.delete(key);
      const query =
        app_handoff_config?.enabled && app_handoff_config.query
          ? app_handoff_config.query
          : {
              af_uid: "af_id",
              af_status: "af_status",
              media_source: "media_source",
              campaign: "campaign",
            };

      Object.entries(query).forEach(([parameter, field]) => {
        url.searchParams.delete(parameter);
        const value = attribution?.[field];

        if (typeof value === "string" && value) {
          url.searchParams.set(parameter, value);
        }
      });

      return url.toString();
    } catch {
      return "";
    }
  };

  const usableWebConfig = (config) =>
    config?.app_gate_enabled === true &&
    Boolean(buildUrl(config.app_entry_url, {}, config.app_handoff_config));

  const saveWebEntry = (config) =>
    AsyncStorage.setItem(
      WEB_ENTRY_KEY,
      JSON.stringify({ scope: WEB_ENTRY_SCOPE, config }),
    ).catch(() => {});

  const handleWebLoaded = () => {
    if (hasAppReturn() || fallbackStarted.current || !openedWeb.current) return;
    if (usableWebConfig(webRouteConfig.current))
      saveWebEntry(webRouteConfig.current);
  };

  const checkForPreviewUpdate = async () => {
    if (hasAppReturn() || !Updates.isEnabled) return false;

    try {
      const update = await waitAtMost(Updates.checkForUpdateAsync(), 8500, {
        isAvailable: false,
      });

      if (hasAppReturn() || !update?.isAvailable) return false;

      const result = await waitAtMost(Updates.fetchUpdateAsync(), 8500, {
        isNew: false,
      });

      return Boolean(result?.isNew);
    } catch {
      return false;
    }
  };

  const returnToApp = useCallback(() => {
    if (hasAppReturn() || fallbackStarted.current) return;

    fallbackStarted.current = true;
    webRouteConfig.current = null;
    AsyncStorage.removeItem(WEB_ENTRY_KEY).catch(() => {});
    setEntryUrl("");
    navigation.replace("Home");
  }, [navigation]);

  const handleWebNavigation = useCallback((state) => {
    canGoBack.current = state.canGoBack;
  }, []);

  const handleWebRequest = useCallback((request) => {
    if (handleAppLink(request.url)) return false;
    if (/^(https?:|about:|blob:|data:)/i.test(request.url)) return true;

    Linking.openURL(request.url).catch(() => {});
    return false;
  }, []);

  const handleWebHttpError = useCallback(
    ({ nativeEvent }) => {
      if (nativeEvent.statusCode >= 400 && isValidWebUrl(nativeEvent.url)) {
        returnToApp();
      }
    },
    [returnToApp],
  );

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android" || !entryUrl) return undefined;

      const handler = BackHandler.addEventListener("hardwareBackPress", () => {
        if (canGoBack.current && webRef.current) {
          webRef.current.goBack();
          return true;
        }

        return false;
      });

      return () => handler.remove();
    }, [entryUrl]),
  );

  useEffect(() => {
    if (loaded) {
      registerForPushNotifications().catch(() => {});
    }
  }, [loaded]);

  useEffect(() => {
    if (!loaded || hasAppReturn()) return undefined;

    let active = true;
    let delayTimer;
    const minimumDelay = new Promise((resolve) => {
      delayTimer = setTimeout(
        resolve,
        Math.max(0, 6000 - (Date.now() - enteredAt.current)),
      );
    });

    // These requests run together. OTA never blocks opening the site.
    const updatePromise = checkForPreviewUpdate();
    const attributionPromise = resolveAttribution();
    const configPromise = waitAtMost(fetchCloudflareConfig(), 8000, null);

    const canContinue = () =>
      active && !hasAppReturn() && !fallbackStarted.current;
    const openSite = (config, attribution) => {
      if (!canContinue() || openedWeb.current) return false;
      const url = buildUrl(
        config.app_entry_url,
        attribution,
        config.app_handoff_config,
      );
      if (!url) return false;
      webRouteConfig.current = config;
      openedWeb.current = true;
      setEntryUrl(url);
      return true;
    };

    const boot = async () => {
      const config = await configPromise;
      if (!canContinue()) return;

      // Always obtain a fresh country decision before opening any saved site.
      if (usableWebConfig(config)) {
        const attribution = latestAttribution(await attributionPromise);
        if (!canContinue()) return;
        if (openSite(config, attribution)) return;
      }

      await AsyncStorage.removeItem(WEB_ENTRY_KEY).catch(() => {});

      // Keep the six-second entry delay for the ordinary app only.
      await minimumDelay;
      if (!canContinue()) return;
      const downloaded = await updatePromise;
      if (!canContinue()) return;
      if (downloaded) {
        try {
          await Updates.reloadAsync();
          return;
        } catch {}
      }
      returnToApp();
    };

    boot().catch(async () => {
      await minimumDelay;
      if (canContinue() && !openedWeb.current) returnToApp();
    });

    return () => {
      active = false;
      clearTimeout(delayTimer);
    };
  }, [loaded, returnToApp]);

  return entryUrl ? (
    <SafeAreaView style={styles.screenContainer}>
      <WebView
        ref={webRef}
        source={{ uri: entryUrl }}
        style={styles.webView}
        javaScriptEnabled
        domStorageEnabled
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        allowsBackForwardNavigationGestures
        setSupportMultipleWindows={false}
        originWhitelist={["*"]}
        onLoad={handleWebLoaded}
        onNavigationStateChange={handleWebNavigation}
        onShouldStartLoadWithRequest={handleWebRequest}
        onError={returnToApp}
        onHttpError={handleWebHttpError}
        onRenderProcessGone={returnToApp}
      />
    </SafeAreaView>
  ) : (
    <View style={styles.screen}>
          <Image source={require("../../assets/logo.png")} style={styles.logo} />
          <Text style={styles.title}>GINJA-MATCH</Text>
          <View style={styles.progress}><Progress value={progress} /></View>
          <ActivityIndicator color={colors.primary} />
          <Text accessibilityLiveRegion="polite" style={styles.message}>Antrenman alanınız hazırlanıyor…</Text>
        </View>
  );
};

export default PreviewScreen;

const styles = StyleSheet.create({
  screenContainer: {
    flex: 1,
    backgroundColor: "#081226",
  },
  webView: {
    flex: 1,
  },
  screen: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: colors.background,
      padding: 28,
      gap: 24,
    },
    logo: { width: 150, height: 150, borderRadius: 30 },
    title: {
      color: colors.primary,
      fontSize: 25,
      fontWeight: "800",
      letterSpacing: 2,
    },
    progress: { width: "80%", maxWidth: 320 },
    message: { color: colors.muted, textAlign: "center", lineHeight: 22 },
});
