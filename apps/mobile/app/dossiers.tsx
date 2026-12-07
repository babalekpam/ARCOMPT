// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
import { useRouter } from "expo-router";
import { Pressable, Text } from "react-native";
import { dossierLabel } from "../src/core/session";
import { useI18n } from "../src/state/i18n";
import { useSession } from "../src/state/session";
import { Badge, BrandHeader, Button, Card, colors, GradientScreen, styles } from "../src/ui/kit";

export default function DossiersScreen() {
  const { dossiers, dossier, select, signOut } = useSession();
  const router = useRouter();
  const { t } = useI18n();
  return (
    <GradientScreen>
      <BrandHeader subtitle={t("company.list")} />
      {dossiers.map((d) => (
        <Pressable key={d.id} accessibilityRole="button" onPress={async () => { await select(d); router.replace("/home"); }}>
          <Card style={d.id === dossier?.id ? { borderColor: colors.accent, borderWidth: 2 } : undefined}>
            <Text style={{ fontSize: 16, fontWeight: "600", color: colors.text }}>{dossierLabel(d)}</Text>
            <Text style={styles.muted}>{t("company.role", { role: d.role })}</Text>
            {d.id === dossier?.id ? <Badge tone="ok" text={t("company.select")} /> : null}
          </Card>
        </Pressable>
      ))}
      <Button variant="secondary" label={t("login.signOut")} onPress={() => { void signOut().then(() => router.replace("/sign-in")); }} />
    </GradientScreen>
  );
}
