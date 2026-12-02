import AsyncStorage from "@react-native-async-storage/async-storage";
import {getNetworkStateAsync} from "expo-network";
import {Platform} from "react-native";
import {supabase} from "@/supabase";
import {jobsConnectionAllowed} from "@/lib/jobs-progress";
import type {TractorClose, TractorWeek} from "@/lib/tractor-programme";

const prefix = (userId:string) => "jspl.tractor.v1." + userId + ".";
export async function tractorUserId() {
  const {data} = await supabase.auth.getSession();
  if (!data.session) throw new Error("Sign in to use Tractor Operations.");
  return data.session.user.id;
}
export async function tractorOnline() {
  return jobsConnectionAllowed(await getNetworkStateAsync(), Platform.OS);
}
export async function cachedTractorWeek(userId:string, week:string):Promise<TractorWeek|null> {
  const raw = await AsyncStorage.getItem(prefix(userId) + "week." + week);
  return raw ? JSON.parse(raw) : null;
}
export async function queueTractorClose(userId:string, report:TractorClose) {
  await AsyncStorage.setItem(prefix(userId) + "close." + report.p_day, JSON.stringify(report));
}
export async function pendingTractorCloses(userId:string):Promise<TractorClose[]> {
  const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix(userId) + "close."));
  if (!keys.length) return [];
  return (await AsyncStorage.multiGet(keys)).flatMap(([, value]) => value ? [JSON.parse(value) as TractorClose] : []);
}
export async function discardTractorClose(userId:string, day:number) {
  await AsyncStorage.removeItem(prefix(userId) + "close." + day);
}
const refreshing = new Map<string, Promise<{data:TractorWeek; errors:string[]}>>();
export async function refreshTractorWeek(userId:string, week:string) {
  const key = userId + "|" + week;
  const active = refreshing.get(key);
  if (active) return active;
  const request = (async () => {
    if (!(await tractorOnline())) throw new Error("Connect to Wi-Fi to sync tractor reports.");
    const errors:string[] = [];
    const access = await supabase.rpc("tractor_programme_week", {p_week:week});
    if (access.error) throw new Error(access.error.message);
    let data = access.data as TractorWeek;
    if (data.canWork) {
      let changed = false;
      for (const report of await pendingTractorCloses(userId)) {
        if (!(await tractorOnline())) {
          errors.push("Wi-Fi disconnected. Saved reports will sync when it reconnects.");
          break;
        }
        const {error} = await supabase.rpc(report.p_lines.some(l=>l.calculated)?"tractor_calculated_close":"tractor_programme_close", report);
        if (error) {
          errors.push(`Programme #${report.p_day}: ${error.message}`);
        } else {
          const pending = (await pendingTractorCloses(userId)).find(item => item.p_day === report.p_day);
          if (pending?.p_request === report.p_request) await discardTractorClose(userId, report.p_day);
          changed = true;
        }
      }
      if (changed) {
        const refreshed = await supabase.rpc("tractor_programme_week", {p_week:week});
        if (refreshed.error) throw new Error(refreshed.error.message);
        data = refreshed.data as TractorWeek;
      }
    }
    await AsyncStorage.setItem(prefix(userId) + "week." + week, JSON.stringify(data));
    return {data, errors};
  })();
  refreshing.set(key, request);
  try { return await request; } finally { refreshing.delete(key); }
}
