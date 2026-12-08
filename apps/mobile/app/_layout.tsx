// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { ClerkProvider } from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import type { ReactNode } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { CLERK_PUBLISHABLE_KEY, DEV_AUTH } from "../src/native/config";
import { ClerkAuthBridge, DevAuthBridge } from "../src/state/auth";
import { I18nProvider, useI18n } from "../src/state/i18n";
import { OutboxProvider } from "../src/state/outbox";
import { SessionProvider } from "../src/state/session";
import { colors, GradientScreen, NoticeBox } from "../src/ui/kit";

function Auth({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  if (DEV_AUTH) return <DevAuthBridge>{children}</DevAuthBridge>;
  if (!CLERK_PUBLISHABLE_KEY) return <GradientScreen><NoticeBox notice={{ kind: "error", message: t("login.missingKey") }} /></GradientScreen>;
  return (
    <ClerkProvider publishableKey={CLERK_PUBLISHABLE_KEY} tokenCache={tokenCache}>
      <ClerkAuthBridge>{children}</ClerkAuthBridge>
    </ClerkProvider>
  );
}

function Routes() {
  const { t } = useI18n();
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.gradientTop }, headerTintColor: colors.onDark, headerShadowVisible: false, headerTitleStyle: { fontWeight: "700" }, headerBackTitle: t("common.back") }}>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="sign-in" options={{ title: t("login.title"), headerBackVisible: false }} />
      <Stack.Screen name="dossiers" options={{ title: t("company.list") }} />
      <Stack.Screen name="mfa" options={{ title: t("mfa.title") }} />
      <Stack.Screen name="home" options={{ title: t("app.name"), headerBackVisible: false }} />
      <Stack.Screen name="capture" options={{ title: t("capture.title") }} />
      <Stack.Screen name="documents/[id]" options={{ title: t("documents.title") }} />
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <I18nProvider>
        <Auth>
          <SessionProvider>
            <OutboxProvider>
              <Routes />
            </OutboxProvider>
          </SessionProvider>
        </Auth>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
