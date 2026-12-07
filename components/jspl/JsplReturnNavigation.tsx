import {useLocalSearchParams,usePathname,useRouter} from "expo-router";
import {Pressable,Text,View} from "react-native";

/** One route-aware return bar for legacy and newer screens. No database or role operations. */
export function JsplReturnNavigation(){
  const pathname=usePathname() ?? "";
  const router=useRouter();
  const params=useLocalSearchParams<{kind?:string}>();
  const path=pathname.toLowerCase();
  if(!path || path==="/" || path.startsWith("/login") || path.startsWith("/pending-access") || path.startsWith("/modal"))return null;
  if(path.startsWith("/sprayer"))return null;
  if(path==="/stock" || path.endsWith("/irrigation_main_dashboard") || path.includes("/home/irrigation/"))return null;
  // Labour screens provide exactly one local top-right return button.
  if(path==="/labour" || path.startsWith("/labour-"))return null;
  // Rainfall screens supply their own return control.
  if(path.includes("/rainfall/") || path==="/rainfall-entry")return null;
  // Stock screens supply their own single return control.
  if(path==="/stock" || path.endsWith("/stock-test") || path.includes("stock-v2-"))return null;
  // These workflows provide their own return button to the originating list or dashboard.
  if(/^\/(buying|cashbook|stock-dashboard|stock-direct-order|direct-issue|spray|job-cards|job-order-receiving|job-requirements|town-trips|outstanding-issues|diesel-costs|labour-payments|labour-payment-admin|labour-payment-history|weighbridge-market-accounts)$/.test(path))return null;
  // Promoted irrigation screens provide their own single branded return control.
  if(path.endsWith('/irrigation_main_dashboard')||path.includes('/home/irrigation/'))return null;
  if(path==='/labour'||path==='/labour-reports'||path==='/labour-date-report')return null;
  if(["/companies","/vehicle-management","/vehicle-detail","/vehicle-types","/vehicle-type-edit"].includes(path))return null;
  const isMain=path.endsWith("/main-dashboard") || path.endsWith("/field-dashboard") || path==="/fuel" || path.endsWith("/fuel") || path==="/weighbridge" || path.endsWith("/wb-admin");
  if(isMain)return null;
  let label="";
  let target="";
  if(path.startsWith("/weighbridge-")||path.includes("/wheat-storage-classification")){
    label="Weighbridge";target="/weighbridge";
  }else if(path.includes("vehicle-detail")){
    label="Vehicle Management";target="/(tabs)/vehicle-management";
  }else if(path.includes("vehicle-management") || path.includes("fields-control")){
    label="Control Panel";target="/(tabs)/control-panel";
  }else if((path.includes("field-control-detail")||path.includes("field-control-list"))&&(params.kind==="crop"||params.kind==="contract")){
    label="Control Panel";target="/(tabs)/control-panel";
  }else if(path.includes("field-control-detail")||path.includes("field-control-list")){
    label="Fields Control";target="/(tabs)/fields-control";
  }else if(path.includes("/home/tracecode-edit")){
    label="Trace Control";target="/(tabs)/field-dashboard";
  }else if(path.includes("/home/field-edit")){
    label="Fields List";target="/(tabs)/home/field-master-dashboard";
  }else if(path.includes("/home/") && /(farm-|field-|crop-|season-|variety-|zesa-point-|rain-gauge-|tracecode-|user-management|control-panel)/.test(path)){
    label="Fields Control";target="/(tabs)/fields-control";
  }else if(path.includes("fuel_")||path.includes("fuel-")||path.includes("/home/fuel")||path.includes("/fuel-planning")){
    label="Fuel";target="/(tabs)/fuel";
  }else if(path.includes("irrigation")){
    label="Irrigation";target="/(tabs)/irrigation_main_dashboard";
  }else if(path.includes("control-panel")){
    label="Main";target="/(tabs)/main-dashboard";
  }
  if(!target)return null;
  return <View pointerEvents="box-none" style={{position:"absolute",top:12,right:16,zIndex:1000,elevation:12,alignItems:"flex-end"}}>
    <Pressable accessibilityRole="button" onPress={()=>router.replace(target as any)} style={{borderWidth:1,borderColor:"#95BEA0",borderRadius:7,paddingHorizontal:16,paddingVertical:7}}>
      <Text style={{color:"#FFFFFF",fontSize:15,fontWeight:"700"}}>{"← "+label}</Text>
    </Pressable>
  </View>;
}
