import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { ReleaseVersion } from "./ReleaseVersion";
import { router } from "expo-router";
import { jsplColors as C, jsplSpacing as S, jsplRadii as R } from "@/constants/jspl-design";

/** Shared JSPL header: branding only; does not alter data or permissions. */
export function JsplModuleHeader({ title, subtitle, showMain = false, showVersion = false, backLabel, backHref, onBack, children }: { title: string; subtitle?: string; showMain?: boolean; showVersion?: boolean; backLabel?: string; backHref?: string; onBack?: () => void; children?: import("react").ReactNode }) {
  return (
    <View style={styles.header}>
      {showVersion && <ReleaseVersion />}
      <View style={styles.brandRow}>
        <Image source={require("../../assets/images/jspl_farm_logo.png")} resizeMode="contain" style={styles.logo} />
        <View style={styles.copy}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle || "John Sole (Private) Limited"}</Text>
        </View>
        {backLabel && (backHref || onBack) && <Pressable accessibilityRole="button" onPress={() => onBack ? onBack() : router.replace(backHref as any)} style={styles.mainButton}><Text style={styles.mainText}>{backLabel}</Text></Pressable>}
        {showMain && !(backLabel && (backHref || onBack)) && <Pressable accessibilityRole="button" onPress={() => router.replace("/(tabs)/main-dashboard")} style={styles.mainButton}><Text style={styles.mainText}>Main</Text></Pressable>}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  header: { backgroundColor: C.primaryDark, borderRadius: R.lg, padding: S.lg, marginBottom: S.lg },
  brandRow: { flexDirection: "row", alignItems: "center" },
  logo: { width: 62, height: 62, marginRight: S.lg, borderRadius: R.sm, backgroundColor: C.surface },
  copy: { flex: 1 },
  mainButton: { borderWidth: 1, borderColor: "#A8CAB3", borderRadius: R.sm, paddingHorizontal: 18, paddingVertical: 10 },
  mainText: { color: C.surface, fontWeight: "700", fontSize: 15 },
  title: { color: C.surface, fontWeight: "800", fontSize: 22 },
  subtitle: { color: "#DCE9DC", marginTop: S.xs, fontSize: 12 },
});
