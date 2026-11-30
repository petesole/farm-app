import {useCallback,useEffect,useState} from "react";
import {ActivityIndicator,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from "react-native";
import {Redirect,useFocusEffect} from "expo-router";
import {JsplModuleHeader} from "@/components/jspl/JsplModuleHeader";
import {JsplSearchCombo} from "@/components/jspl/JsplSearchCombo";
import {jsplColors as C,jsplRadii as R,jsplSpacing as S} from "@/constants/jspl-design";
import {supabase} from "@/supabase";

type Staff={user_id:string;email:string;active:boolean;assigned_at:string|null};
export default function JobsAppStaffScreen(){
 const [admin,setAdmin]=useState<boolean|null>(null),[rows,setRows]=useState<Staff[]>([]),[search,setSearch]=useState(""),[selected,setSelected]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState("");
 const load=useCallback(async()=>{const {data,error}=await supabase.rpc("jobs_app_staff_list");if(error){setError(error.message);return;}setRows((data??[]) as Staff[]);setError("");},[]);
 useEffect(()=>{let live=true;(async()=>{const [{data:user,error:userError},{data:roles,error:roleError}]=await Promise.all([supabase.auth.getUser(),supabase.rpc("my_farm_app_roles")]);if(!live)return;
  setAdmin(!userError&&!!user.user&&!roleError&&Array.isArray(roles)&&roles.some((r:string)=>String(r).toLowerCase()==="admin"));})();return()=>{live=false;};},[]);
 useFocusEffect(useCallback(()=>{if(admin)void load();},[admin,load]));
 const query=search.trim().toLowerCase(),visible=rows.filter(r=>!query||r.email.toLowerCase().includes(query));
 const userOptions=visible.map(r=>({id:r.user_id,label:r.email+(r.active?" · Jobs App enabled":"")}));
 async function assign(active:boolean){if(!selected||busy)return;setBusy(true);setError("");try{
  const {error}=await supabase.rpc("jobs_app_assign_staff",{p_user_id:selected,p_active:active});
  if(error)throw new Error(error.message);await load();
 }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 if(admin===null)return <View style={s.center}><ActivityIndicator/></View>;
 if(!admin)return <Redirect href="/(tabs)/jobs-app"/>;
 return <ScrollView contentContainerStyle={s.page}>
  <JsplModuleHeader title="Jobs App users" backLabel="Jobs App" backHref="/(tabs)/jobs-app"/>
  <View style={s.card}><Text style={s.title}>Jobs App access</Text><Text style={s.hint}>Assign access to an existing signed-in user. The Jobs App role grants progress reporting only.</Text>
   <TextInput value={search} onChangeText={value=>{setSearch(value);setSelected("");}} placeholder="Search user email" style={s.input} autoCapitalize="none" autoCorrect={false}/>
   <JsplSearchCombo label="User" selector="product" value={selected} onChange={value=>setSelected(String(value??""))} options={userOptions} placeholder="Select a user"/>
   <View style={s.buttons}><Pressable disabled={busy||!selected} onPress={()=>void assign(true)} style={s.primary}><Text style={s.primaryText}>{busy?"Saving…":"Enable Jobs App"}</Text></Pressable>
    <Pressable disabled={busy||!selected} onPress={()=>void assign(false)} style={s.secondary}><Text style={s.secondaryText}>Disable</Text></Pressable></View>
   {!!error&&<Text style={s.error}>{error}</Text>}
  </View>
  <View style={s.card}><Text style={s.title}>Assigned users</Text>{rows.filter(r=>r.active).map(r=><View key={r.user_id} style={s.row}><Text style={s.email}>{r.email}</Text><Text style={s.enabled}>Enabled</Text></View>)}
   {!rows.some(r=>r.active)&&<Text style={s.hint}>No users are assigned yet.</Text>}
  </View>
 </ScrollView>;
}
const s=StyleSheet.create({page:{padding:S.lg,backgroundColor:C.background,flexGrow:1,gap:S.md} as const,center:{flex:1,justifyContent:"center"} as const,
 card:{backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.lg,gap:S.md} as const,title:{fontSize:18,fontWeight:"800",color:C.text},
 hint:{color:C.textSecondary,fontSize:13},input:{backgroundColor:C.background,borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.md,color:C.text},
 buttons:{flexDirection:"row",gap:S.sm} as const,primary:{backgroundColor:C.primary,borderRadius:R.md,padding:S.md} as const,primaryText:{color:"#fff",fontWeight:"800"},
 secondary:{borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.md} as const,secondaryText:{color:C.text,fontWeight:"700"},
 row:{borderTopWidth:1,borderColor:C.border,paddingVertical:S.sm,flexDirection:"row",justifyContent:"space-between"} as const,email:{color:C.text},enabled:{color:C.primary,fontWeight:"700"},error:{color:C.danger}
});
