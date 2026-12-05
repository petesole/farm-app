export function isChemical(type?:string|null){return /^chemicals?$/i.test(type?.trim()??'');}
export function isFertilizer(type?:string|null){return /^fertili[sz]ers?$/i.test(type?.trim()??'');}
export function hasStockMeasure(type?:string|null){return isChemical(type)||isFertilizer(type);}
export function stockMeasure(unit?:string|null):'Lts'|'Kgs'|''{
 const value=unit?.trim()??'';
 if(/^(?:l|lts?|litres?|liters?)$/i.test(value))return 'Lts';
 if(/^(?:kgs?|kilograms?)$/i.test(value))return 'Kgs';
 return '';
}
export function concentrationUnit(unit:string){return unit==='Lts'?'g/L':unit==='Kgs'?'g/kg':'';}
export function displayConcentration(unit:string){return unit==='g/L'?'g/Lt':unit;}
