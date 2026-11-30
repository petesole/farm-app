import { StyleSheet, Text } from "react-native";
import { jsplColors, jsplSpacing } from "../../constants/jspl-design";
import { runningVersion } from "./running-version";

export function ReleaseVersion() {
  return <Text selectable style={styles.version}>{runningVersion()}</Text>;
}

const styles = StyleSheet.create({
  version: { color: jsplColors.surface, alignSelf: "flex-start", fontSize: 12, fontWeight: "600", marginBottom: jsplSpacing.sm },
});
