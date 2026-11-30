import { JsplModuleHeader } from "@/components/jspl/JsplModuleHeader";
import { supabase } from "../../../supabase";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

type ReceivedRow = {
  fuel_received_id: number;
  fuel_received_date: string;
  invoice_no: string | null;
  fuel_received: number | null;
  supplier: { supplier_name: string } | { supplier_name: string }[] | null;
};

function firstDayOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function monthStartISO(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}-01`;
}

function nextMonthStartISO(d: Date): string {
  return monthStartISO(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}

function formatMonth(d: Date): string {
  return d.toLocaleString("en", { month: "long", year: "numeric" });
}

function formatDate(iso: string): string {
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(iso);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

function supplierName(row: ReceivedRow): string {
  const supplier = Array.isArray(row.supplier) ? row.supplier[0] : row.supplier;
  return supplier?.supplier_name ?? "—";
}

export default function FuelReceivedMonthlyScreen() {
  const [selectedMonth, setSelectedMonth] = useState<Date>(() =>
    firstDayOfMonth(new Date())
  );
  const [rows, setRows] = useState<ReceivedRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);

    const { data, error } = await supabase
      .from("fuel_received")
      .select(
        "fuel_received_id,fuel_received_date,invoice_no,fuel_received,supplier:supplier_id(supplier_name)"
      )
      .gte("fuel_received_date", monthStartISO(selectedMonth))
      .lt("fuel_received_date", nextMonthStartISO(selectedMonth))
      .order("fuel_received_date", { ascending: true })
      .order("fuel_received_id", { ascending: true })
      .limit(2000);

    if (error) {
      setErr(error.message);
      setRows([]);
    } else {
      setRows((data ?? []) as ReceivedRow[]);
    }
    setLoading(false);
  }, [selectedMonth]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const totalLitres = useMemo(
    () => rows.reduce((sum, row) => sum + (Number(row.fuel_received) || 0), 0),
    [rows]
  );

  const changeMonth = (delta: number) => {
    setSelectedMonth(
      new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + delta, 1)
    );
  };

  return (
    <View style={styles.container}>
      <JsplModuleHeader title="Monthly Fuel Received" />
      <View style={styles.topRow}>
        <Pressable onPress={() => router.replace("/(tabs)/fuel")} style={styles.closeBtn}>
          <Text style={styles.closeText}>Close</Text>
        </Pressable>
        <View style={styles.monthRow}>
          <Pressable onPress={() => changeMonth(-1)} style={styles.monthBtn}>
            <Text>{"<"}</Text>
          </Pressable>
          <Text style={styles.monthText}>{formatMonth(selectedMonth)}</Text>
          <Pressable onPress={() => changeMonth(1)} style={styles.monthBtn}>
            <Text>{">"}</Text>
          </Pressable>
        </View>
      </View>

      {loading ? (
        <ActivityIndicator style={{ marginTop: 20 }} />
      ) : err ? (
        <Text style={styles.error}>Error: {err}</Text>
      ) : (
        <ScrollView>
          <View style={styles.headerRow}>
            <Text style={[styles.dateCell, styles.header]}>Received Date</Text>
            <Text style={[styles.supplierCell, styles.header]}>Supplier</Text>
            <Text style={[styles.invoiceCell, styles.header]}>Invoice Number</Text>
            <Text style={[styles.litresCell, styles.header, styles.right]}>Litres</Text>
          </View>

          {rows.length === 0 ? (
            <Text style={styles.small}>No fuel received this month.</Text>
          ) : (
            rows.map((row) => (
              <View key={row.fuel_received_id} style={styles.row}>
                <Text style={styles.dateCell}>{formatDate(row.fuel_received_date)}</Text>
                <Text style={styles.supplierCell} numberOfLines={2}>
                  {supplierName(row)}
                </Text>
                <Text style={styles.invoiceCell} numberOfLines={2}>
                  {row.invoice_no?.trim() || "—"}
                </Text>
                <Text style={[styles.litresCell, styles.right]}>
                  {(Number(row.fuel_received) || 0).toFixed(2)}
                </Text>
              </View>
            ))
          )}

          <View style={styles.totalRow}>
            <Text style={[styles.dateCell, styles.totalText]}>TOTAL</Text>
            <Text style={[styles.supplierCell, styles.totalText]} />
            <Text style={[styles.invoiceCell, styles.totalText]} />
            <Text style={[styles.litresCell, styles.totalText, styles.right]}>
              {totalLitres.toFixed(2)}
            </Text>
          </View>
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16 },
  topRow: { marginBottom: 12 },
  closeBtn: { alignSelf: "flex-end", paddingVertical: 6, paddingHorizontal: 10 },
  closeText: { fontWeight: "700" },
  monthRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 6,
  },
  monthBtn: { padding: 10, borderWidth: 1, borderRadius: 10 },
  monthText: { fontSize: 18, fontWeight: "700" },
  headerRow: {
    flexDirection: "row",
    borderBottomWidth: 1,
    paddingBottom: 6,
    marginBottom: 6,
  },
  row: { flexDirection: "row", paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  dateCell: { flex: 0.95 },
  supplierCell: { flex: 1.35 },
  invoiceCell: { flex: 1.15 },
  litresCell: { flex: 0.8 },
  header: { fontWeight: "800" },
  right: { textAlign: "right" },
  small: { opacity: 0.7, marginTop: 8 },
  error: { color: "red", marginTop: 12 },
  totalRow: { flexDirection: "row", paddingVertical: 10, marginTop: 10, borderTopWidth: 2 },
  totalText: { fontWeight: "900" },
});
