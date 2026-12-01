import {useLocalSearchParams} from "expo-router";
import {ScrollView} from "react-native";
import {DailyPlanning} from "./(tabs)/tractor-operations";
import {JsplModuleHeader} from "@/components/jspl/JsplModuleHeader";
import {tractorToday} from "@/lib/tractor-programme";
import {jsplColors as C} from "@/constants/jspl-design";

export default function TractorTask(){
  const {date,vehicle,id,area}=useLocalSearchParams<{date:string;vehicle:string;id:string;area:string}>();
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{padding:16,backgroundColor:C.background,flexGrow:1}}>
    <JsplModuleHeader title="Tractor Programme" backLabel="Tractor Job Planning" backHref="/(tabs)/tractor-operations?entry=planning"/>
    <DailyPlanning key={[date,vehicle,id].join("|")} today={tractorToday()} task={{date,vehicle:Number(vehicle),id,area}}/>
  </ScrollView>;
}
