const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const config = require("../app.json");
const eas = require("../eas.json");
const pkg = require("../package.json");

function loadComponent(file, dependencies) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const {outputText} = ts.transpileModule(source, {compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2020, jsx:ts.JsxEmit.ReactJSX,
  }});
  const output = {};
  new Function("require","exports",outputText)(name => {
    if (name === "react/jsx-runtime") return require(name);
    if (Object.hasOwn(dependencies,name)) return dependencies[name];
    throw new Error("Missing test dependency " + name);
  }, output);
  return output;
}
function descendants(element) {
  if (!React.isValidElement(element)) return [];
  return [element,...React.Children.toArray(element.props.children).flatMap(descendants)];
}
const rn = {Platform:{OS:"android"},StyleSheet:{create:styles=>styles},Text:"Text",View:"View",
  Image:"Image",Pressable:"Pressable",TextInput:"TextInput",ScrollView:"ScrollView",useWindowDimensions:()=>({width:360})};
const design = {jsplColors:{primaryDark:"#103D2B",surface:"#fff"},jsplSpacing:{sm:8},jsplRadii:{}};
const application = {nativeApplicationVersion:"2.3.4",nativeBuildVersion:"27"};
const updates = {isEnabled:true,channel:"production",isEmbeddedLaunch:true,updateId:"12345678-abcd-4000-9000-0123456789ab"};
const constants = {executionEnvironment:"standalone"};
const {runningVersion:label} = loadComponent("components/jspl/running-version.native.ts",{
  "expo-application":application, "expo-updates":updates,
  "expo-constants":{default:constants,ExecutionEnvironment:{StoreClient:"storeClient"}},
  "../../app.json":{default:config},
});
const {ReleaseVersion} = loadComponent("components/jspl/ReleaseVersion.tsx",{
  "react-native":rn, "../../constants/jspl-design":design, "./running-version":{runningVersion:label},
});
assert.equal(ReleaseVersion().props.children,label());
assert.equal(label(),"v2.3.4 · Build 27 · production · Original");
updates.isEmbeddedLaunch=false;
assert.equal(label(),"v2.3.4 · Build 27 · production · Update 12345678");
updates.channel="preview";
assert(label().includes("preview"));
application.nativeBuildVersion="28";
assert(label().includes("Build 28"));
const web = loadComponent("components/jspl/running-version.ts",{"../../app.json":{default:config}});
assert.equal(web.runningVersion(),`v${config.expo.version} · Web`);
constants.executionEnvironment="storeClient";
assert.equal(label(),`v${config.expo.version} · Expo Go`);

const {JsplModuleHeader} = loadComponent("components/jspl/JsplModuleHeader.tsx",{
  "react-native":rn, "expo-router":{}, "./ReleaseVersion":{ReleaseVersion},
  "@/constants/jspl-design":design,"../../assets/images/jspl_farm_logo.png":1,
});
const deps = {
  "react-native":rn,"@/constants/jspl-design":design,"@/supabase":{}, "expo-router":{},
  "@/components/jspl/JsplModuleHeader":{JsplModuleHeader},
  react:{useState:value=>[value===null?true:value,()=>{}],useEffect:()=>{},useMemo:fn=>fn()},
};
for (const [file, extra] of [
  ["app/login.tsx",{"@/components/themed-text":{ThemedText:"Text"},"@/components/themed-view":{ThemedView:"View"},
    "@/lib/sprayer-identity":{},"@/utils/sprayer-api":{},"@/utils/sprayer-config":{SPRAYER_APP:false},
    "@/utils/stock-workflow":{},"@react-native-async-storage/async-storage":{}}],
  ["app/(tabs)/main-dashboard.tsx",{"@/components/jspl/JsplDashboardButton":{JsplDashboardButton:"Button"},"@expo/vector-icons/MaterialIcons":{default:"Icon"}}],
]) {
  const screen = loadComponent(file,{...deps,...extra}).default();
  const header = descendants(screen).find(node=>node.type===JsplModuleHeader);
  assert(header, file+" contains the branded header");
  const rendered = JsplModuleHeader(header.props);
  assert.equal(rendered.props.style.backgroundColor,design.jsplColors.primaryDark);
  assert.equal(React.Children.toArray(rendered.props.children)[0].type,ReleaseVersion);
}
assert.equal(ReleaseVersion().props.style.alignSelf,"flex-start");
assert.equal(pkg.version, config.expo.version);
assert.equal(config.expo.runtimeVersion.policy,"appVersion");
const farm = eas.build["farm-apk"];
assert.equal(farm.android.buildType,"apk");
assert.equal(farm.channel,"production");
assert.equal(farm.autoIncrement,true);
console.log("Version labels, native build identity, update channels and farm APK configuration passed.");
