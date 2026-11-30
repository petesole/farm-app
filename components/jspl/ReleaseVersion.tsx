import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Updates from "expo-updates";
import { Platform, StyleSheet, Text } from "react-native";
import appConfig from "../../app.json";
import { jsplColors, jsplSpacing } from "../../constants/jspl-design";

function runningVersion() {
  const version = appConfig.expo.version;
  if (Platform.OS === "web") return `v${version} · Web`;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return `v${version} · Expo Go`;

  const parts = [`v${nativeApplicationVersion ?? version}`];
  if (nativeBuildVersion) parts.push(`Build ${nativeBuildVersion}`);
  if (Updates.channel) parts.push(Updates.channel);
  if (Updates.isEnabled) {
    if (Updates.isEmbeddedLaunch) parts.push("Original");
    else if (Updates.updateId) parts.push(`Update ${Updates.updateId.slice(0, 8)}`);
  }
  return parts.join(" · ");
}

export function ReleaseVersion() {
  return <Text selectable style={styles.version}>{runningVersion()}</Text>;
}

const styles = StyleSheet.create({
  version: { color: jsplColors.surface, alignSelf: "flex-start", fontSize: 12, fontWeight: "600", marginBottom: jsplSpacing.sm },
});
