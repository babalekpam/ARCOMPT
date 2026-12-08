// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Composants d'interface. Palette sarcelle foncée : dégradé de fond pour les
 * écrans d'accueil et de connexion, sarcelle vive pour les actions et l'étape
 * active, fond clair pour les écrans de travail (lisibilité des montants).
 */
import { LinearGradient } from "expo-linear-gradient";
import { createContext, useContext, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Notice } from "../core/errors";

export const colors = {
  /** Dégradé : haut, milieu, bas. */
  gradientTop: "#04595A",
  gradientMid: "#043C3C",
  gradientBottom: "#031616",
  /** Actions, étape active, liens (4,6:1 sur blanc). */
  accent: "#0D837D",
  /** Icône du logo. */
  logo: "#0C8F8C",
  brand: "#043C3C",
  onDark: "#FFFFFF",
  onDarkMuted: "#CDE7E5",
  bg: "#F8FAFC",
  card: "#FFFFFF",
  border: "#E2E8F0",
  text: "#0F172A",
  muted: "#475569",
  danger: "#B91C1C",
  dangerBg: "#FEF2F2",
  warnBg: "#FFFBEB",
  warn: "#92400E",
  infoBg: "#EFF6FF",
  info: "#1E3A8A",
  okBg: "#ECFDF5",
  ok: "#065F46",
};

/** Surface courante : le texte posé directement sur le dégradé passe en clair. */
const Surface = createContext<"light" | "dark">("light");
const useDark = () => useContext(Surface) === "dark";

export const GRADIENT = [colors.gradientTop, colors.gradientMid, colors.gradientBottom] as const;

/** Écran sur le dégradé sarcelle (connexion, choix du dossier, double authentification). */
export function GradientScreen({ children }: { children: ReactNode }) {
  return (
    <LinearGradient colors={GRADIENT} locations={[0, 0.55, 1]} style={{ flex: 1 }}>
      <SafeAreaView style={{ flex: 1 }} edges={["bottom", "left", "right"]}>
        <Surface.Provider value="dark">
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">{children}</ScrollView>
        </Surface.Provider>
      </SafeAreaView>
    </LinearGradient>
  );
}

/** Marque ARCOMPT (barres de l'histogramme du logo web), en sarcelle. */
export function Logo({ size = 56 }: { size?: number }) {
  const u = size / 120;
  const bar = (x: number, y: number, h: number) => (
    <View key={x} style={{ position: "absolute", left: x * u, top: y * u, width: 13 * u, height: h * u, borderRadius: 3 * u, backgroundColor: colors.logo }} />
  );
  return (
    <View accessibilityRole="image" accessibilityLabel="ARCOMPT" style={{ width: size, height: size }}>
      {bar(16, 56, 38)}{bar(34.75, 38, 56)}{bar(53.5, 20, 74)}{bar(72.25, 38, 56)}{bar(91, 56, 38)}
      <View style={{ position: "absolute", left: 10 * u, top: 94 * u, width: 100 * u, height: 5 * u, borderRadius: 2.5 * u, backgroundColor: colors.logo }} />
    </View>
  );
}

/** En-tête de marque : logo et nom, sur le dégradé. */
export function BrandHeader({ subtitle }: { subtitle?: string }) {
  return (
    <View style={{ alignItems: "center", gap: 8, paddingVertical: 24 }}>
      <Logo />
      <Text style={{ color: colors.onDark, fontSize: 28, fontWeight: "800", letterSpacing: 1 }}>ARCOMPT</Text>
      {subtitle ? <Text style={{ color: colors.onDarkMuted, textAlign: "center" }}>{subtitle}</Text> : null}
    </View>
  );
}

export function Screen({ children, scroll = true }: { children: ReactNode; scroll?: boolean }) {
  return (
    <SafeAreaView style={styles.safe} edges={["bottom", "left", "right"]}>
      {scroll ? <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">{children}</ScrollView> : <View style={[styles.content, { flex: 1 }]}>{children}</View>}
    </SafeAreaView>
  );
}

export function Title({ children }: { children: ReactNode }) {
  const dark = useDark();
  return <Text style={[styles.title, dark && { color: colors.onDark }]} accessibilityRole="header">{children}</Text>;
}

export function Muted({ children }: { children: ReactNode }) {
  const dark = useDark();
  return <Text style={[styles.muted, dark && { color: colors.onDarkMuted }]}>{children}</Text>;
}

/** Carte blanche : son contenu repasse en surface claire, même posée sur le dégradé. */
export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}><Surface.Provider value="light">{children}</Surface.Provider></View>;
}

export function Button({ label, onPress, variant = "primary", disabled, busy }: { label: string; onPress: () => void; variant?: "primary" | "secondary" | "danger"; disabled?: boolean; busy?: boolean }) {
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy }}
      onPress={off ? undefined : onPress}
      style={({ pressed }) => [styles.btn, variant === "primary" ? styles.btnPrimary : variant === "danger" ? styles.btnDanger : styles.btnSecondary, (pressed || off) && { opacity: 0.6 }]}
    >
      {busy ? <ActivityIndicator color={variant === "secondary" ? colors.accent : "#fff"} /> : <Text style={[styles.btnText, variant === "secondary" && { color: colors.brand }]}>{label}</Text>}
    </Pressable>
  );
}

export function Field({ label, ...props }: { label: string } & TextInputProps) {
  const dark = useDark();
  return (
    <View style={{ gap: 4 }}>
      <Text style={[styles.label, dark && { color: colors.onDarkMuted }]}>{label}</Text>
      <TextInput placeholderTextColor="#94A3B8" style={styles.input} {...props} />
    </View>
  );
}

const TONE: Record<Notice["kind"], { bg: string; fg: string }> = {
  upgrade: { bg: colors.infoBg, fg: colors.info },
  mfa: { bg: colors.warnBg, fg: colors.warn },
  suspended: { bg: colors.dangerBg, fg: colors.danger },
  session: { bg: colors.warnBg, fg: colors.warn },
  denied: { bg: colors.dangerBg, fg: colors.danger },
  offline: { bg: colors.warnBg, fg: colors.warn },
  unavailable: { bg: colors.warnBg, fg: colors.warn },
  invalid: { bg: colors.dangerBg, fg: colors.danger },
  error: { bg: colors.dangerBg, fg: colors.danger },
};

/** Message affiché : celui du serveur. Une montée en gamme n'est pas présentée comme une erreur. */
export function NoticeBox({ notice, title, children }: { notice: Pick<Notice, "kind" | "message">; title?: string; children?: ReactNode }) {
  const tone = TONE[notice.kind];
  return (
    <View style={[styles.notice, { backgroundColor: tone.bg }]} accessibilityRole={notice.kind === "upgrade" ? "text" : "alert"}>
      {title ? <Text style={[styles.noticeTitle, { color: tone.fg }]}>{title}</Text> : null}
      <Text style={{ color: tone.fg }}>{notice.message}</Text>
      {children}
    </View>
  );
}

export function Banner({ tone, text }: { tone: "ok" | "info" | "warn"; text: string }) {
  const c = tone === "ok" ? { bg: colors.okBg, fg: colors.ok } : tone === "info" ? { bg: colors.infoBg, fg: colors.info } : { bg: colors.warnBg, fg: colors.warn };
  return <View style={[styles.notice, { backgroundColor: c.bg }]}><Text style={{ color: c.fg }}>{text}</Text></View>;
}

export function Badge({ text, tone = "neutral" }: { text: string; tone?: "neutral" | "ok" | "warn" | "danger" | "info" }) {
  const c = { neutral: ["#F1F5F9", colors.muted], ok: [colors.okBg, colors.ok], warn: [colors.warnBg, colors.warn], danger: [colors.dangerBg, colors.danger], info: [colors.infoBg, colors.info] }[tone];
  return <View style={[styles.badge, { backgroundColor: c[0] }]}><Text style={{ color: c[1], fontSize: 12, fontWeight: "600" }}>{text}</Text></View>;
}

export function Loading({ label }: { label: string }) {
  const dark = useDark();
  return <View style={{ padding: 32, alignItems: "center", gap: 8 }}><ActivityIndicator color={dark ? colors.onDark : colors.accent} /><Text style={[styles.muted, dark && { color: colors.onDarkMuted }]}>{label}</Text></View>;
}

export const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, gap: 12 },
  title: { fontSize: 22, fontWeight: "700", color: colors.brand },
  muted: { color: colors.muted, fontSize: 14 },
  card: { backgroundColor: colors.card, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 14, gap: 8 },
  btn: { minHeight: 48, borderRadius: 10, paddingHorizontal: 16, alignItems: "center", justifyContent: "center" },
  btnPrimary: { backgroundColor: colors.accent },
  btnSecondary: { backgroundColor: "#fff", borderWidth: 1, borderColor: colors.border },
  btnDanger: { backgroundColor: colors.danger },
  btnText: { color: "#fff", fontWeight: "600", fontSize: 16 },
  label: { color: colors.muted, fontSize: 13, fontWeight: "600" },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, minHeight: 46, backgroundColor: "#fff", color: colors.text, fontSize: 16 },
  notice: { borderRadius: 10, padding: 12, gap: 6 },
  noticeTitle: { fontWeight: "700" },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3, alignSelf: "flex-start" },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
});
