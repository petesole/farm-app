import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Updates from "expo-updates";
import appConfig from "../../app.json";

export function runningVersion() {
  const version = appConfig.expo.version;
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
