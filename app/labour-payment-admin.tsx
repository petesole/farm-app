import {Redirect} from 'expo-router';

export default function LabourPaymentAdminRoute(){
  return <Redirect href={{pathname:'/(tabs)/cashbook',params:{view:'labour'}}}/>;
}
