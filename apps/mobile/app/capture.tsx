// SPDX-FileCopyrightText: © ARGILETTE LLC — ARCOMPT, plateforme comptable OHADA (arcompt.com)
// SPDX-License-Identifier: LicenseRef-ARGILETTE-Proprietary
/**
 * Capture multipage : cadre de visée, jusqu'à 10 pages, reprise, rotation ou
 * retrait d'une page. Une page part en JPEG, plusieurs en un seul PDF assemblé
 * sur l'appareil. Les photos restent dans le cache privé de l'application,
 * jamais dans la galerie.
 */
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { MAX_CAPTURE_PAGES } from "../src/core/capture";
import type { Notice } from "../src/core/errors";
import { assemblePages, discardTemp, PAGE_QUALITY, rotatePage } from "../src/native/capture-native";
import { useI18n } from "../src/state/i18n";
import { useEnqueue } from "../src/state/outbox";
import { Button, colors, Muted, NoticeBox, Screen } from "../src/ui/kit";
import { captureNotice } from "../src/ui/labels";

export default function CaptureScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const router = useRouter();
  const enqueue = useEnqueue();
  const { t } = useI18n();
  const [pages, setPages] = useState<string[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [retake, setRetake] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  const sent = useRef(false);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  // Pages abandonnées (retour sans envoyer) : supprimées du cache.
  useEffect(() => () => { if (!sent.current) pagesRef.current.forEach(discardTemp); }, []);

  if (!permission) return <Screen><Muted>{t("common.loading")}</Muted></Screen>;
  if (!permission.granted) {
    return (
      <Screen>
        <Muted>{t("capture.permission")}</Muted>
        <Button label={t("capture.allow")} onPress={() => { void requestPermission(); }} />
      </Screen>
    );
  }

  const full = pages.length >= MAX_CAPTURE_PAGES && retake === null;

  const shoot = async () => {
    if (!camera.current || busy || full) return;
    setBusy(true);
    setError(null);
    try {
      const photo = await camera.current.takePictureAsync({ quality: PAGE_QUALITY, exif: false });
      if (retake !== null) {
        const old = pages[retake];
        setPages((p) => p.map((u, i) => (i === retake ? photo.uri : u)));
        if (old) discardTemp(old);
        setRetake(null);
        setSelected(null);
      } else {
        setPages((p) => [...p, photo.uri]);
      }
    } catch (e) {
      setError(captureNotice(e, t));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async (i: number) => {
    const uri = pages[i];
    if (!uri) return;
    setBusy(true);
    try {
      const next = await rotatePage(uri);
      setPages((p) => p.map((u, j) => (j === i ? next : u)));
    } catch (e) {
      setError(captureNotice(e, t));
    } finally {
      setBusy(false);
    }
  };

  const remove = (i: number) => {
    const uri = pages[i];
    setPages((p) => p.filter((_, j) => j !== i));
    if (uri) discardTemp(uri);
    setSelected(null);
    setRetake(null);
  };

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const capture = await assemblePages(pages, new Date());
      const { deduped } = await enqueue(capture);
      sent.current = true;
      pages.forEach(discardTemp);
      router.replace({ pathname: "/home", params: { flash: deduped ? "dup" : "queued" } });
    } catch (e) {
      setError(captureNotice(e, t));
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: "#000" }} edges={["bottom", "left", "right"]}>
      <View style={{ flex: 1 }}>
        <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" animateShutter />
        <View pointerEvents="none" style={s.guideWrap}>
          <View style={s.guide} />
          <Text style={s.guideText}>{retake !== null ? `${t("capture.retake")} ${retake + 1}` : t("capture.guide")}</Text>
        </View>
      </View>
      <View style={s.panel}>
        {error ? <NoticeBox notice={error} /> : null}
        <Text style={{ color: "#fff" }}>{full ? t("capture.maxReached", { max: MAX_CAPTURE_PAGES }) : t("capture.pages", { n: pages.length, max: MAX_CAPTURE_PAGES })}</Text>
        {pages.length > 0 ? (
          <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>
            {pages.map((uri, i) => (
              <Pressable key={uri} onPress={() => setSelected(selected === i ? null : i)} accessibilityLabel={`${i + 1}`}>
                <Image source={{ uri }} style={[s.thumb, selected === i && { borderColor: colors.accent }]} />
                <Text style={s.thumbNo}>{i + 1}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        {selected !== null ? (
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1 }}><Button variant="secondary" label={t("capture.retake")} onPress={() => setRetake(selected)} /></View>
            <View style={{ flex: 1 }}><Button variant="secondary" label={t("capture.rotate")} disabled={busy} onPress={() => { void rotate(selected); }} /></View>
            <View style={{ flex: 1 }}><Button variant="secondary" label={t("capture.remove")} onPress={() => remove(selected)} /></View>
          </View>
        ) : null}
        <View style={{ flexDirection: "row", gap: 8 }}>
          <View style={{ flex: 1 }}><Button label={t("capture.shoot")} busy={busy && pages.length === 0} disabled={full || busy} onPress={() => { void shoot(); }} /></View>
          <View style={{ flex: 1 }}><Button variant="secondary" label={busy && pages.length > 0 ? t("capture.sending") : t("capture.send")} disabled={pages.length === 0 || busy || retake !== null} onPress={() => { void send(); }} /></View>
        </View>
      </View>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  guideWrap: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: 24 },
  guide: { width: "86%", aspectRatio: 1 / 1.414, borderWidth: 2, borderColor: "rgba(255,255,255,0.9)", borderRadius: 8 },
  guideText: { marginTop: 12, color: "#fff", backgroundColor: "rgba(0,0,0,0.5)", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6 },
  panel: { backgroundColor: colors.gradientMid, padding: 12, gap: 10 },
  thumb: { width: 54, height: 76, borderRadius: 4, borderWidth: 2, borderColor: "transparent", backgroundColor: "#333" },
  thumbNo: { position: "absolute", bottom: 2, right: 4, color: "#fff", fontWeight: "700", textShadowColor: "#000", textShadowRadius: 2 },
});
