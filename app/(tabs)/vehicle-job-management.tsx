import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Redirect, router, useFocusEffect } from "expo-router";
import { JsplSearchCombo } from "@/components/jspl/JsplSearchCombo";
import { JsplModuleHeader } from "@/components/jspl/JsplModuleHeader";
import { jsplColors as C, jsplSpacing as S, jsplRadii as R } from "@/constants/jspl-design";
import { supabase } from "@/supabase";

type VehicleJob = { vehicle_job_id: number; vehicle_job_name: string; crop_id: number | null; discontinue: boolean | null };
type Crop = { crop_id: number; crop_name: string; active?: boolean | null };

export default function VehicleJobManagement() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [rows, setRows] = useState<VehicleJob[]>([]);
  const [crops, setCrops] = useState<Crop[]>([]);
  const [cropFilter, setCropFilter] = useState<number | null>(null);
  const [statusFilter, setStatusFilter] = useState<"active" | "all" | "discontinued">("active");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      const { data: user, error: userError } = await supabase.auth.getUser();
      if (userError || !user.user) { setAllowed(false); setLoading(false); return; }
      const { data: roles, error: rolesError } = await supabase.rpc("my_farm_app_roles");
      const admin = !rolesError && Array.isArray(roles) && roles.some((role: string) => String(role).trim().toLowerCase() === "admin");
      setAllowed(admin);
    })();
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    const [jobs, cropRows] = await Promise.all([
      supabase.from("vehicle_job").select("vehicle_job_id,vehicle_job_name,crop_id,discontinue").order("vehicle_job_name"),
      supabase.from("crop").select("crop_id,crop_name,active").order("crop_name"),
    ]);
    if (jobs.error || cropRows.error) {
      setError(jobs.error?.message || cropRows.error?.message || "Could not load vehicle jobs.");
      setLoading(false);
      return;
    }
    setRows((jobs.data ?? []) as VehicleJob[]);
    setCrops((cropRows.data ?? []) as Crop[]);
    setError("");
    setLoading(false);
  }, []);

  useFocusEffect(useCallback(() => { if (allowed) void load(); }, [allowed, load]));

  if (allowed === null) return <ActivityIndicator />;
  if (!allowed) return <Redirect href="/(tabs)/fuel" />;

  const cropNames = new Map(crops.map(crop => [crop.crop_id, crop.crop_name]));
  const query = search.trim().toLowerCase();
  const matchingStatus = rows.filter(row =>
    statusFilter === "all" || (statusFilter === "active" ? row.discontinue !== true : row.discontinue === true)
  );
  const matchingSearch = matchingStatus.filter(row =>
    !query || (row.vehicle_job_name ?? "").toLowerCase().includes(query) ||
    (row.crop_id != null && (cropNames.get(row.crop_id) ?? "").toLowerCase().includes(query))
  );
  const availableCrops = crops.filter(crop => matchingSearch.some(row => row.crop_id === crop.crop_id));
  const filtered = matchingSearch.filter(row => cropFilter === null || row.crop_id === cropFilter);

  async function setJobActive(item: VehicleJob, active: boolean) {
    const { data, error: updateError } = await supabase.from("vehicle_job")
      .update({ discontinue: !active })
      .eq("vehicle_job_id", item.vehicle_job_id)
      .select("vehicle_job_id");
    if (updateError || !data?.length) {
      setError(updateError?.message || "The status change was not confirmed. Refresh and check the job before trying again.");
      return;
    }
    setRows(previous => previous.map(row => row.vehicle_job_id === item.vehicle_job_id ? { ...row, discontinue: !active } : row));
    setError("");
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <JsplModuleHeader title="Vehicle Jobs" backLabel="Control Panel" backHref="/(tabs)/control-panel" />
      <Pressable style={styles.add} onPress={() => router.push({ pathname: "/(tabs)/vehicle-job-detail", params: { mode: "create" } })}>
        <Text style={styles.addText}>+ Add Vehicle Job</Text>
      </Pressable>

      <TextInput value={search} onChangeText={value => { setSearch(value); setCropFilter(null); }} placeholder="Search vehicle jobs" style={styles.input} autoCapitalize="none" autoCorrect={false} />
      <JsplSearchCombo label="Crop" selector="crop" value={cropFilter ?? "all"} onChange={value => setCropFilter(value == null || value === "all" ? null : Number(value))}
        options={[{ id: "all", label: "All crops" }, ...availableCrops.map(crop => ({ id: crop.crop_id, label: crop.crop_name }))]}
        placeholder="Search crops" />
      <JsplSearchCombo label="Job status" selector="product" value={statusFilter} onChange={value => { setStatusFilter((value ?? "active") as typeof statusFilter); setCropFilter(null); }}
        options={[{ id: "active", label: "Active" }, { id: "all", label: "All" }, { id: "discontinued", label: "Discontinued" }]}
        placeholder="Filter by status" />

      {!!error && <Text style={styles.error}>{error}</Text>}
      <Text style={styles.count}>{loading ? "Loading vehicle jobs…" : "Showing " + filtered.length + " of " + rows.length + " vehicle jobs"}</Text>
      {!loading && filtered.map(item => (
        <View key={item.vehicle_job_id} style={styles.row}>
          <View style={styles.details}>
            <Text style={styles.name}>{item.vehicle_job_name}</Text>
            <Text style={styles.crop}>{item.crop_id == null ? "No crop assigned" : cropNames.get(item.crop_id) ?? "Crop unavailable"}</Text>
          </View>
          <View style={styles.status}>
            <Text style={styles.statusText}>{item.discontinue ? "Discontinued" : "Active"}</Text>
            <Switch value={item.discontinue !== true} onValueChange={value => void setJobActive(item, value)}
              trackColor={{ false: C.border, true: C.primary }} />
          </View>
          <Pressable style={styles.edit} onPress={() => router.push({ pathname: "/(tabs)/vehicle-job-detail", params: { id: String(item.vehicle_job_id) } })}>
            <Text style={styles.editText}>Edit</Text>
          </Pressable>
        </View>
      ))}
      {!loading && filtered.length === 0 && <Text style={styles.empty}>No vehicle jobs match these filters.</Text>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: S.xl, backgroundColor: C.background, flexGrow: 1 },
  add: { alignSelf: "flex-start", backgroundColor: C.primary, paddingHorizontal: S.lg, paddingVertical: S.md, borderRadius: R.md, marginBottom: S.lg },
  addText: { color: "#fff", fontWeight: "700" },
  input: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: R.md, padding: S.md, marginBottom: S.md },
  row: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: R.md, padding: S.md, marginTop: S.sm, flexDirection: "row", alignItems: "center", gap: S.md },
  details: { flex: 1, minWidth: 120 },
  name: { color: C.text, fontWeight: "700", fontSize: 16 },
  crop: { color: C.textSecondary, marginTop: 4 },
  status: { alignItems: "center", minWidth: 90 },
  statusText: { color: C.text, fontSize: 12, marginBottom: 2 },
  edit: { borderWidth: 1, borderColor: C.border, borderRadius: R.sm, paddingHorizontal: S.md, paddingVertical: S.sm },
  editText: { color: C.primary, fontWeight: "700" },
  count: { color: C.textSecondary, marginVertical: S.md },
  empty: { color: C.textSecondary, marginTop: S.lg },
  error: { color: C.danger, marginTop: S.md },
});
