import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useEffect, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { Redirect, router } from "expo-router";
import { supabase } from "@/supabase";
import { JsplModuleHeader } from "@/components/jspl/JsplModuleHeader";
import { JsplDashboardButton } from "@/components/jspl/JsplDashboardButton";
import { jsplColors as C, jsplSpacing as S } from "@/constants/jspl-design";

export default function MainDashboard() {
  const { width } = useWindowDimensions();
  const compact = width < 640;
  const tileStyle = { width: compact ? "100%" : 240, maxWidth: "100%" } as const;
  const [verified, setVerified] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data: auth, error: authError } = await supabase.auth.getUser();
        if (authError || !auth.user) { if (active) setVerified(false); return; }
        const { data: roles, error } = await supabase.rpc("my_farm_app_roles");
        if (active) setVerified(!error && Array.isArray(roles) && roles.some((r: string) => String(r).trim().toLowerCase() === "admin"));
      } catch { if (active) setVerified(false); }
    })();
    return () => { active = false; };
  }, []);
  if (verified === null) return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator /></View>;
  if (!verified) return <Redirect href="/(tabs)/fuel" />;
  return (
    <ScrollView showsVerticalScrollIndicator contentContainerStyle={{ flexGrow: 1, backgroundColor: C.background, padding: S.xl, paddingBottom: S.xl }}>
      <JsplModuleHeader showVersion title="Main Dashboard" subtitle="John Sole (Private) Limited · Farm Management" />
      <Text style={{ fontSize: 19, fontWeight: "700", color: C.text, marginBottom: S.xl }}>Select a module</Text>
      <View style={{ flexDirection: compact ? "column" : "row", flexWrap: compact ? "nowrap" : "wrap", gap: S.lg }}>
        <View style={tileStyle}><JsplDashboardButton title="Trace" description="TraceCode management" onPress={() => router.push("/(tabs)/field-dashboard")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Weighbridge" description="Weighbridge management" onPress={() => router.push("/weighbridge")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Fuel" description="Fuel management" onPress={() => router.push("/(tabs)/fuel")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Operations" description="Weekly jobs and machine-hour reports" onPress={() => router.push("/(tabs)/jobs-app")} /></View>

        <View style={tileStyle}><JsplDashboardButton title="Pastel" description="Fuel Report and Monthly Allocations (view only)" onPress={() => router.push("/(tabs)/pastel-dashboard")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Cashbook" description="Cash transactions and reconciliation" icon={<MaterialIcons name="account-balance-wallet" size={26} color={C.primaryDark}/>} onPress={() => router.push("/cashbook")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Buying" description="Job Cards, orders, receiving and allocations" icon={<MaterialIcons name="shopping-cart" size={26} color={C.primaryDark}/>} onPress={() => router.push("/buying")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Stock" description="Balances, issues, stocktakes and spray planning" icon={<MaterialIcons name="inventory-2" size={26} color={C.primaryDark}/>} onPress={() => router.push("/stock")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Labour" description="Daily labour entry and costing" onPress={() => router.push("/(tabs)/labour")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Rainfall" description="Record readings and view rainfall reports" onPress={() => router.push("/home/rainfall/rainfall_index")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Irrigation" description="Water requirements, schedules and applied irrigation" onPress={() => router.push("/(tabs)/irrigation_main_dashboard")} /></View>
        <View style={tileStyle}><JsplDashboardButton title="Control Panel" description="Admin setup and management" onPress={() => router.push("/(tabs)/control-panel")} /></View>
      </View>
    </ScrollView>
  );
}

