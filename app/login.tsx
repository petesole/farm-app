import { JsplModuleHeader } from "@/components/jspl/JsplModuleHeader";
import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { supabase } from "@/supabase";
import {clearPhoneIdentity} from '@/lib/sprayer-identity';
import {verifyPhoneAccess} from '@/utils/sprayer-api';
import {SPRAYER_APP} from '@/utils/sprayer-config';
import {stockRequest} from '@/utils/stock-workflow';
import AsyncStorage from "@react-native-async-storage/async-storage";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import {
  ActivityIndicator,
  ScrollView,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from "react-native";

function norm(s: string | null | undefined) {
  return (s ?? "").toString().trim().toLowerCase();
}

function landingForRole(roleName: string) {
  const r = norm(roleName);

  if (r === "admin") return "/(tabs)/main-dashboard";
  if (r === "operations") return "/(tabs)/jobs-app";
  if (r === "irrigation") return "/(tabs)/irrigation_main_dashboard";
  if (r === "sprayer") return "/sprayer";
  if (r === "buyer") return "/(tabs)/buying";
  if (r === "stock") return "/stock";
  if (r === "driver") return "/(tabs)/town-trips";
  if (r === "workshop") return "/(tabs)/job-cards";
  if (r === "manager") return "/(tabs)/fuel";
  if (r === "rainfall") return "/rainfall-entry";
  if (r === "labour") return "/(tabs)/labour";
  if (r === "fuel") return "/(tabs)/fuel";
  if (r === "pastel") return "/(tabs)/pastel-dashboard";

  return "/login";
}

export default function LoginScreen() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const canSubmit = useMemo(() => {
    return norm(username).length > 0 && password.length > 0 && !busy;
  }, [username, password, busy]);

  async function onLogin() {
    try {
      setBusy(true);
      setStatus("Signing in...");

      const u = norm(username);
      const p = password;
      // Shared web/native authentication: never query the legacy public.login table.
      const { data: auth, error: authError } = await supabase.auth.signInWithPassword({
        email: u,
        password: p,
      });
      if (authError || !auth.user) {
        setStatus(authError?.message || "Unable to sign in.");
        return;
      }

      await clearPhoneIdentity();
      // Roles must come from the server; local storage is UI-only, not authorization.
      const { data: access, error: accessError } = await supabase.rpc("my_farm_app_roles");
      if (accessError) {
        await supabase.auth.signOut();
        setStatus("Unable to verify access: " + accessError.message);
        return;
      }
      const roles = (access || []).map((r: string) => norm(r));
      let sprayerAccess=false;
      try {
        const stock=(await stockRequest("?stock_access=1")).access;
        sprayerAccess=stock?.is_sprayer===true;
        if(stock?.home_role)roles.push(stock.home_role);
        else if(stock?.is_stock)roles.push("stock");
        else if(stock?.is_buyer)roles.push("buyer");
        if(stock?.is_driver)roles.push("driver");
        if(stock?.is_workshop)roles.push("workshop");
      } catch { /* Other assigned modules remain available when Stock is offline. */ }
      const { data: jobsAccess, error: jobsAccessError } = await supabase.rpc("jobs_app_can_access");
      const canUseJobsApp = !jobsAccessError && jobsAccess === true;
      const hasFarmingRole = roles.some((r: string) => ["admin", "manager", "fuel", "labour", "rainfall", "irrigation", "stock", "buyer", "driver", "workshop", "pastel"].includes(r));
      if (SPRAYER_APP || (!hasFarmingRole && !canUseJobsApp && sprayerAccess)) {
        if (!sprayerAccess) {
          await supabase.auth.signOut();
          setStatus("Unable to verify Sprayer access for this account.");
          return;
        }
        try {
          await verifyPhoneAccess();
        } catch {
          await supabase.auth.signOut();
          setStatus("Unable to verify access with the Sprayer service.");
          return;
        }
        await AsyncStorage.setItem("app_user",JSON.stringify({user_id:auth.user.id,username:auth.user.email,role:"sprayer"}));
        await AsyncStorage.setItem("role","sprayer");
        router.replace(landingForRole("sprayer"));
        return;
      }
      if (!hasFarmingRole && !canUseJobsApp) {
        await supabase.auth.signOut();
        setStatus("Your account has no assigned Farm Management role.");
        return;
      }
      const role =
        ["admin", "manager", "fuel", "labour", "rainfall", "irrigation", "scouting", "scout", "scouter", "stock", "buyer", "driver", "workshop", "pastel"]
          .find((r) => roles.includes(r)) || (canUseJobsApp ? "operations" : roles[0]);
      await AsyncStorage.setItem(
        "app_user",
        JSON.stringify({ user_id: auth.user.id, username: auth.user.email, role })
      );
      await AsyncStorage.setItem("role", role);
      router.replace(landingForRole(role));
    } catch (e: any) {
      setStatus(`Login exception: ${e?.message ?? "Unknown error"}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ThemedView style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <JsplModuleHeader title="JSPL Farm Management" showVersion />

        <ThemedText style={styles.label}>{"Email"}</ThemedText>
        <TextInput
          value={username}
          onChangeText={setUsername}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.input}
          placeholder={"email@example.com"}
        />

        <View style={{ height: 10 }} />

        <ThemedText style={styles.label}>Password</ThemedText>
        <TextInput
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.input}
          placeholder="password"
        />

        <View style={{ height: 16 }} />

        <Pressable
          disabled={!canSubmit}
          onPress={onLogin}
          style={[styles.btn, !canSubmit && { opacity: 0.5 }]}
        >
          {busy ? (
            <ActivityIndicator />
          ) : (
            <ThemedText style={styles.btnText}>Sign In</ThemedText>
          )}
        </Pressable>

        {status ? <ThemedText style={styles.status}>{status}</ThemedText> : null}
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    padding: 20,
  },
  label: {
    opacity: 0.7,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderColor: "rgba(150,150,150,0.4)",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  btn: {
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "rgba(150,150,150,0.4)",
  },
  btnText: {
    fontWeight: "700",
  },
  status: {
    marginTop: 14,
    opacity: 0.8,
  },
});
