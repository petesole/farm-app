import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { JsplSearchCombo } from "@/components/jspl/JsplSearchCombo";
import { JsplModuleHeader } from "@/components/jspl/JsplModuleHeader";
import { jsplColors as C, jsplSpacing as S, jsplRadii as R } from "@/constants/jspl-design";
import { supabase } from "@/supabase";

type Crop = { crop_id: number; crop_name: string; active?: boolean | null };
type VehicleJob = { vehicle_job_id: number; vehicle_job_name: string; crop_id: number | null; discontinue: boolean | null };

export default function VehicleJobDetail() {
  const { id, mode } = useLocalSearchParams<{ id?: string; mode?: string }>();
  const creating = mode === "create" || id === "new";
  const parsedId = Number(id);
  const jobId = !creating && Number.isSafeInteger(parsedId) && parsedId > 0 ? parsedId : null;
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [crops, setCrops] = useState<Crop[]>([]);
  const [name, setName] = useState("");
  const [cropId, setCropId] = useState<number | null>(null);
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    (async () => {
      const { data: user, error: userError } = await supabase.auth.getUser();
      if (userError || !user.user) { if (mounted) { setAllowed(false); setLoading(false); } return; }
      const { data: roles, error: rolesError } = await supabase.rpc("my_farm_app_roles");
      const admin = !rolesError && Array.isArray(roles) && roles.some((role: string) => String(role).trim().toLowerCase() === "admin");
      if (!mounted) return;
      setAllowed(admin);
      if (!admin) { setLoading(false); return; }

      const [cropRows, job] = await Promise.all([
        supabase.from("crop").select("crop_id,crop_name,active").order("crop_name"),
        jobId ? supabase.from("vehicle_job").select("vehicle_job_id,vehicle_job_name,crop_id,discontinue").eq("vehicle_job_id", jobId).single() : Promise.resolve({ data: null, error: null }),
      ]);
      if (!mounted) return;
      if (cropRows.error || job.error) { setError(cropRows.error?.message || job.error?.message || "Could not load vehicle job."); setLoading(false); return; }
      setCrops((cropRows.data ?? []) as Crop[]);
      if (job.data) {
        const row = job.data as VehicleJob;
        setName(row.vehicle_job_name ?? "");
        setCropId(row.crop_id ?? null);
        setActive(row.discontinue !== true);
      }
      setLoading(false);
    })();
    return () => { mounted = false; };
  }, [jobId]);

  async function save() {
    if (!name.trim()) { setError("Vehicle job name is required."); return; }
    setBusy(true);
    setError("");
    const payload = { vehicle_job_name: name.trim(), crop_id: cropId, discontinue: !active };
    try {
      const response = jobId
        ? await supabase.from("vehicle_job").update(payload).eq("vehicle_job_id", jobId).select("vehicle_job_id")
        : await supabase.from("vehicle_job").insert(payload).select("vehicle_job_id");
      if (response.error) { setError(response.error.message); return; }
      if (!response.data?.length) { setError("The save was not confirmed. Check the job list before trying again."); return; }
      router.replace("/(tabs)/vehicle-job-management");
    } catch (e) {
      setError("Save not confirmed: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  if (allowed === null || loading) return <ActivityIndicator />;
  if (!allowed) return <Redirect href="/(tabs)/fuel" />;

  const cropOptions = crops.filter(crop => crop.active !== false || crop.crop_id === cropId)
    .map(crop => ({ id: crop.crop_id, label: crop.crop_name }));
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <JsplModuleHeader title={jobId ? "Edit Vehicle Job" : "Add Vehicle Job"} backLabel="Vehicle Jobs" backHref="/(tabs)/vehicle-job-management" />
      <Text style={styles.label}>Vehicle job name</Text>
      <TextInput accessibilityLabel="Vehicle job name" value={name} onChangeText={setName} style={styles.input} />
      <JsplSearchCombo label="Crop" selector="crop" value={cropId ?? "none"} onChange={value => setCropId(value == null || value === "none" ? null : Number(value))}
        options={[{ id: "none", label: "No crop" }, ...cropOptions]} placeholder="Choose a crop" />
      <View style={styles.line}>
        <View><Text style={styles.label}>Active</Text><Text style={styles.hint}>Turn off to discontinue this vehicle job.</Text></View>
        <Switch value={active} onValueChange={setActive} trackColor={{ false: C.border, true: C.primary }} />
      </View>
      {!!error && <Text style={styles.error}>{error}</Text>}
      <Pressable disabled={busy} onPress={() => void save()} style={[styles.save, busy && styles.disabled]}>
        <Text style={styles.saveText}>{busy ? "Saving…" : "Save Vehicle Job"}</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: S.xl, backgroundColor: C.background, flexGrow: 1 },
  label: { color: C.text, fontWeight: "700", marginBottom: S.xs },
  input: { backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: R.md, padding: S.md, marginBottom: S.lg, color: C.text },
  line: { borderBottomWidth: 1, borderColor: C.border, paddingVertical: S.md, marginTop: S.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: S.md },
  hint: { color: C.textSecondary, marginTop: S.xs },
  error: { color: C.danger, marginTop: S.md },
  save: { backgroundColor: C.primary, padding: S.lg, borderRadius: R.md, marginTop: S.xl, alignItems: "center" },
  disabled: { opacity: 0.6 },
  saveText: { color: "#fff", fontWeight: "700" },
});
