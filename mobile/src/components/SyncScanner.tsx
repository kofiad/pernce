// SPDX-License-Identifier: AGPL-3.0-only
import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { parseLinkQr } from "@pernce/core";
import { useT } from "../lib/i18n";
import { Button, T } from "./ui";

/** scanner (docs/design M33): the camera, full screen, a 240px guide, and
 * Cancel. Pernce link codes only: anything else (or a code for another
 * server) says so under the guide and scanning goes on. */
export function SyncScanner({ server, onCode, onCancel }: { server: string | null; onCode: (text: string) => void; onCancel: () => void }) {
  const t = useT();
  const l = t.sync.link;
  const [permission, requestPermission] = useCameraPermissions();
  const [hint, setHint] = useState<"scanHint" | "notPernce" | "otherServer">("scanHint");
  const done = useRef(false);

  if (!permission) return <View style={s.root} />;
  if (!permission.granted) {
    return (
      <View style={[s.root, { padding: 24, justifyContent: "center", gap: 16 }]}>
        <Text style={s.text}>{l.cameraNeeded}</Text>
        <Button label={l.allowCamera} onPress={() => requestPermission()} />
        <Button label={t.common.cancel} variant="outline" onPress={onCancel} />
      </View>
    );
  }
  return (
    <View style={s.root}>
      <CameraView
        style={StyleSheet.absoluteFill}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
        onBarcodeScanned={({ data }) => {
          if (done.current) return;
          const qr = parseLinkQr(data);
          if (!qr) return setHint("notPernce");
          if (server && qr.origin !== server) return setHint("otherServer");
          done.current = true;
          onCode(data);
        }}
      />
      <View style={s.guide} pointerEvents="none">
        {[s.tl, s.tr, s.bl, s.br].map((corner, i) => (
          <View key={i} style={[s.corner, corner]} />
        ))}
      </View>
      <T variant="bodySm" color="#fff" style={s.hint}>
        {l[hint]}
      </T>
      <View style={s.cancel}>
        <Button label={t.common.cancel} variant="outline" onPress={onCancel} style={{ borderColor: "rgba(255,255,255,0.55)" }} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#0b0b0c" },
  text: { color: "#fff", fontSize: 15, textAlign: "center" },
  guide: { position: "absolute", top: "50%", left: "50%", width: 240, height: 240, marginLeft: -120, marginTop: -150 },
  corner: { position: "absolute", width: 40, height: 40, borderColor: "#fff", borderRadius: 6 },
  tl: { top: 0, left: 0, borderTopWidth: 4, borderLeftWidth: 4 },
  tr: { top: 0, right: 0, borderTopWidth: 4, borderRightWidth: 4 },
  bl: { bottom: 0, left: 0, borderBottomWidth: 4, borderLeftWidth: 4 },
  br: { bottom: 0, right: 0, borderBottomWidth: 4, borderRightWidth: 4 },
  hint: { position: "absolute", top: "50%", marginTop: 110, left: 24, right: 24, textAlign: "center" },
  cancel: { position: "absolute", left: 24, right: 24, bottom: 48 },
});
