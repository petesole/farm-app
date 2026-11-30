import appConfig from "../../app.json";

export function runningVersion() {
  return `v${appConfig.expo.version} · Web`;
}
