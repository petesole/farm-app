import { Redirect } from "expo-router";
import { LabourEntryForm } from "@/components/labour/LabourEntryForm";

export default function LabourPreview() {
  if (!__DEV__) return <Redirect href="/labour-entry" />;
  return <LabourEntryForm preview />;
}
