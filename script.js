/* HeatWatch SIH 26083 - location-aware weather and UTCI dashboard.
   Weather: Open-Meteo. Explicit presentation demo values are kept separate
   from validated UTCI results and clearly marked throughout the interface.
*/
"use strict";

const CONFIG = {
  defaultLocation: { name: "Chennai, Tamil Nadu, India", latitude: 13.0827, longitude: 80.2707 },
  weatherUrl: "https://api.open-meteo.com/v1/forecast",
  geocodingUrl: "https://geocoding-api.open-meteo.com/v1/search",
  utciEndpoint: "", // Set to your secure HTTPS backend endpoint.
  cacheKey: "heatwatch_sih26083_location_cache_v2",
  alertKey: "heatwatch_sih26083_location_alerts_v2",
  csvKey: "heatwatch_sih26083_imported_readings_v1"
};
const state = {
  location: CONFIG.defaultLocation, weather: null, utci: null, source: "none",
  updatedAt: null, offline: !navigator.onLine, map: null, marker: null, sampleZones: [],
  charts: {}, alerts: [], searchResults: [], csvRows: [], demoMode: true
};
const DEMO = {
  utci: 35.6,
  zones: [
    {name:"Sample Zone 1",lat:0.020,lng:-0.018,value:23.8},
    {name:"Sample Zone 2",lat:-0.018,lng:0.018,value:29.4},
    {name:"Sample Zone 3",lat:0.026,lng:0.026,value:35.6},
    {name:"Sample Zone 4",lat:-0.027,lng:-0.028,value:40.2},
    {name:"Sample Zone 5",lat:0.004,lng:0.045,value:47.1}
  ]
};
const displayedUtci = () => state.demoMode ? {value:DEMO.utci,category:category(DEMO.utci),source:"Illustrative sample · demo mode"} : state.utci;
const $ = id => document.getElementById(id);
const fmt = (v,d=1) => Number.isFinite(Number(v)) ? Number(v).toFixed(d) : "--";
const escapeHtml = s => String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const category = v => v < 26 ? "No or slight heat stress" : v < 32 ? "Moderate heat stress" : v < 38 ? "Strong heat stress" : v < 46 ? "Very strong heat stress" : "Extreme heat stress";
const riskName = v => v >= 46 ? "Extreme" : v >= 38 ? "Very high" : v >= 32 ? "High" : v >= 26 ? "Moderate" : "Low";
const riskColor = r => ({Low:"#42c995",Moderate:"#f5c451",High:"#ff923d","Very high":"#ff713d",Extreme:"#ff5b5b"}[r] || "#91a4b9");
const riskClass = v => v>=46?"extreme-label":v>=38?"very-high-label":v>=32?"high-label":v>=26?"moderate-label":"low-label";
function toast(message) {
  const node=document.createElement("div"); node.className="toast"; node.textContent=message;
  $("toastStack").appendChild(node); setTimeout(()=>node.remove(),4200);
}
function setConnection(){
  state.offline=!navigator.onLine;
  $("connectionPill").classList.toggle("offline",state.offline);
  $("connectionText").textContent=state.offline?"Offline · cached":"Online";
}
function setUpdated(){
  $("lastUpdated").textContent=state.updatedAt ? `${new Date(state.updatedAt).toLocaleString()} · ${state.source}` : "No weather data";
}
function weatherText(code){
  if(code===0)return "Clear sky"; if([1,2,3].includes(code))return "Partly cloudy";
  if([45,48].includes(code))return "Fog"; if([51,53,55,56,57].includes(code))return "Drizzle";
  if([61,63,65,66,67,80,81,82].includes(code))return "Rain";
  if([71,73,75,77,85,86].includes(code))return "Snow"; if([95,96,99].includes(code))return "Thunderstorm";
  return "Weather conditions unavailable";
}
function parseCsvText(text){
  const rows=[]; let row=[], cell="", quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='"'){
      if(quoted&&text[i+1]==='"'){cell+='"';i++;} else quoted=!quoted;
    } else if(ch===","&&!quoted){row.push(cell);cell="";}
    else if((ch==="\n"||ch==="\r")&&!quoted){
      row.push(cell); if(row.some(v=>v.trim()))rows.push(row);
      row=[];cell="";if(ch==="\r"&&text[i+1]==="\n")i++;
    } else cell+=ch;
  }
  if(cell.length||row.length){row.push(cell);if(row.some(v=>v.trim()))rows.push(row);}
  return rows;
}
function normalizeCsvHeader(value){return String(value||"").replace(/^\uFEFF/,"").toLowerCase().replace(/[^a-z0-9]/g,"");}
function importCsvText(text){
  const table=parseCsvText(text);
  if(table.length<2)throw new Error("The CSV needs a header row and at least one reading.");
  const headers=table[0].map(normalizeCsvHeader), aliases={
    timestamp:["timestamp","datetime","time","recordedat"],location:["location","place","ward"],
    temperature:["temperaturec","airtemperaturec","temperature","airtemperature","tempc"],
    humidity:["humiditypercent","relativehumiditypercent","humidity","relativehumidity"],
    wind:["windspeedkmh","windspeed","windkmh"],solar:["solarradiationwm2","solarradiation","solarwm2"],
    globe:["globetemperaturec","blackglobetemperaturec","globetemperature"]
  };
  const index={}; for(const [key,names] of Object.entries(aliases))index[key]=headers.findIndex(h=>names.includes(h));
  if(index.timestamp<0||index.location<0)throw new Error("CSV must include timestamp and location columns.");
  if(!["temperature","humidity","wind","solar","globe"].some(k=>index[k]>=0))throw new Error("CSV must include at least one supported measurement column.");
  const rows=table.slice(1).map((cells,i)=>{
    const get=k=>index[k]>=0?String(cells[index[k]]??"").trim():"";
    const item={timestamp:get("timestamp"),location:get("location"),temperature:get("temperature"),humidity:get("humidity"),wind:get("wind"),solar:get("solar"),globe:get("globe")};
    if(!item.timestamp||!item.location)throw new Error(`Row ${i+2}: timestamp and location are required.`);
    const measurements=["temperature","humidity","wind","solar","globe"].filter(k=>index[k]>=0);
    if(!measurements.some(k=>item[k]!==""))throw new Error(`Row ${i+2}: enter at least one measurement.`);
    for(const k of measurements)if(item[k]!==""&&!Number.isFinite(Number(item[k])))throw new Error(`Row ${i+2}: ${k} must be a number or blank.`);
    return item;
  });
  return rows;
}
function renderCsvRows(){
  const body=$("csvRows"); if(!body)return; body.replaceChildren();
  if(!state.csvRows.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=7;td.className="empty-cell";td.textContent="Import a CSV file to view local readings.";tr.appendChild(td);body.appendChild(tr);$("csvStatus").textContent="No imported readings yet.";return;}
  state.csvRows.forEach(r=>{const tr=document.createElement("tr");[r.timestamp,r.location,r.temperature,r.humidity,r.wind,r.solar,r.globe].forEach(v=>{const td=document.createElement("td");td.textContent=v||"—";tr.appendChild(td);});body.appendChild(tr);});
  $("csvStatus").textContent=`${state.csvRows.length} locally saved reading${state.csvRows.length===1?"":"s"} · available offline`;
}
function loadCsvRows(){try{const saved=JSON.parse(localStorage.getItem(CONFIG.csvKey)||"[]");state.csvRows=Array.isArray(saved)?saved:[];}catch(e){state.csvRows=[];}}
async function handleCsvImport(file){
  if(!file)return;
  try{const rows=importCsvText(await file.text());state.csvRows=rows;localStorage.setItem(CONFIG.csvKey,JSON.stringify(rows));renderCsvRows();toast(`${rows.length} readings imported for offline viewing.`);}
  catch(e){$("csvStatus").textContent=e.message;toast(e.message);}
  finally{$("csvFileInput").value="";}
}
function downloadCsvTemplate(){
  const content="timestamp,location,temperature_c,humidity_percent,wind_speed_kmh,solar_radiation_w_m2,globe_temperature_c\n";
  const link=document.createElement("a"),url=URL.createObjectURL(new Blob([content],{type:"text/csv;charset=utf-8"}));
  link.href=url;link.download="heatwatch_sensor_template.csv";link.click();URL.revokeObjectURL(url);
}
function saveCache(){
  try{localStorage.setItem(CONFIG.cacheKey,JSON.stringify({location:state.location,weather:state.weather,utci:state.utci,updatedAt:state.updatedAt}));}catch(e){console.warn("Cache save failed",e);}
}
function loadCache(){
  try{const x=JSON.parse(localStorage.getItem(CONFIG.cacheKey)||"null"); if(!x||!x.weather)return false;
    state.location=x.location||CONFIG.defaultLocation; state.weather=x.weather; state.utci=x.utci||null; state.updatedAt=x.updatedAt; state.source="cached"; return true;
  }catch(e){return false;}
}
async function geocodePlace(query){
  const u=new URL(CONFIG.geocodingUrl); u.search=new URLSearchParams({name:query,count:"8",language:"en",format:"json"});
  const r=await fetch(u); if(!r.ok)throw new Error("Location search failed"); const j=await r.json();
  if(!j.results?.length)throw new Error("No matching place found. Try a city or town name.");
  return j.results.map(x=>({name:[x.name,x.admin1,x.country].filter(Boolean).join(", "),latitude:x.latitude,longitude:x.longitude,country:x.country}));
}
async function fetchWeatherForLocation(location){
  if(!navigator.onLine)throw new Error("You are offline. Only saved information is available.");
  const u=new URL(CONFIG.weatherUrl); u.search=new URLSearchParams({
    latitude:location.latitude,longitude:location.longitude,
    current:"temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m",
    hourly:"temperature_2m,relative_humidity_2m,wind_speed_10m,shortwave_radiation,direct_radiation,diffuse_radiation",
    daily:"temperature_2m_max,temperature_2m_min,precipitation_sum",forecast_days:"5",timezone:"auto"
  });
  const r=await fetch(u,{cache:"no-store"}); if(!r.ok)throw new Error(`Weather service returned ${r.status}`);
  const d=await r.json(); if(!d.current)throw new Error("Weather service returned no current conditions");
  const c=d.current;
  state.location=location;
  state.weather = {
    temperature: c.temperature_2m,
    humidity: c.relative_humidity_2m,
    apparent: c.apparent_temperature,
    windKmh: c.wind_speed_10m,
    windMs: c.wind_speed_10m / 3.6,
    code: c.weather_code,
    time: c.time,
    hourly: d.hourly,
    daily: d.daily
};
  state.utci=null; state.source="live"; state.updatedAt=new Date().toISOString();
  if(CONFIG.utciEndpoint) await fetchValidatedUtci();
  saveCache(); renderAll();
}
async function fetchValidatedUtci(){
  const w=state.weather; if(!w||!CONFIG.utciEndpoint)return null;
  const payload={air_temperature_c:w.temperature,relative_humidity_percent:w.humidity,wind_speed_10m_ms:w.windMs,mean_radiant_temperature_c:null,latitude:state.location.latitude,longitude:state.location.longitude};
  const r=await fetch(CONFIG.utciEndpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  if(!r.ok)throw new Error(`UTCI service returned ${r.status}`); const j=await r.json();
  if(!Number.isFinite(Number(j.utci_c))||j.method_validated!==true)throw new Error("UTCI service did not return a validated result");
  state.utci={value:Number(j.utci_c),category:j.category||category(Number(j.utci_c)),source:"validated UTCI service"}; saveCache(); return state.utci;
}
function renderWeather(){
  const w=state.weather; if(!w)return;
  $("temperature").textContent=fmt(w.temperature); $("humidity").textContent=fmt(w.humidity,0);
  $("wind").textContent=fmt(w.windKmh); $("weatherDescription").textContent=weatherText(w.code);
  $("currentLocationTitle").textContent=`${state.location.name} Weather`;
  $("activeLocationSide").textContent=state.location.name;
  $("weatherSourceLabel").textContent=`${state.location.name} · Open-Meteo`;
  $("mapLocationLabel").textContent=state.location.name;
  const u=displayedUtci();
  $("overallRiskChip").textContent=state.demoMode?"SAMPLE DEMO · NOT LIVE":state.utci?"VALIDATED UTCI":"UTCI unavailable";
  $("utciSource").textContent=state.demoMode?"SAMPLE · not measured":state.utci?"Validated calculation":"Not calculated";
  $("utciValue").textContent=u?fmt(u.value):"--";
  $("utciCategory").textContent=u?(state.demoMode?`SAMPLE · ${u.category}`:u.category):"Awaiting validated UTCI service";
  $("utciLarge").textContent=u?fmt(u.value):"--";
  $("utciLargeCategory").textContent=u?(state.demoMode?`SAMPLE · ${u.category}`:u.category):"UTCI not calculated";
  $("utciLargeDescription").textContent=state.demoMode?"Illustrative presentation value only. It is not calculated from the live weather, and is not a measured or validated UTCI result.":state.utci?"Calculated by the configured validated UTCI service.":"Weather is available, but a validated UTCI result needs mean radiant temperature and a configured calculation service.";
  $("utciMethod").textContent=state.demoMode?"SAMPLE DEMO VALUE · NOT CALCULATED":""+(state.utci?"VALIDATED UTCI SERVICE RESULT":"NOT CALCULATED · UTCI service not connected");
  $("inputTa").textContent=`${fmt(w.temperature)} °C`; $("inputRh").textContent=`${fmt(w.humidity,0)} %`;
  $("inputWind").textContent=`${fmt(w.windMs)} m/s`; $("inputTmrt").textContent="Not supplied by weather feed";
  $("insightTitle").textContent=w.temperature>=35?"Elevated air temperature":"Stay heat-aware";
  $("insightText").textContent=w.temperature>=35?"Air temperature is elevated. Reduce strenuous outdoor activity, drink water regularly and follow local public-health advisories.":"Drink water regularly, use shade and monitor local weather advisories.";
  renderForecast(w.daily);
  const demoButton=$("demoModeToggle"); if(demoButton)demoButton.textContent=state.demoMode?"Turn sample demo off":"Turn sample demo on";
  const notice=document.querySelector(".demo-notice"); if(notice)notice.classList.toggle("demo-disabled",!state.demoMode);
  setUpdated();
}
function renderForecast(d){
  const box=$("fiveDayForecast"); if(!box)return;
  if(!d?.time?.length){box.innerHTML='<div class="empty-state">Five-day forecast is temporarily unavailable. Check the connection and use Refresh to try again; no forecast values are invented.</div>';return;}
  box.innerHTML=d.time.slice(0,5).map((day,i)=>`<article class="forecast-day"><strong>${i===0?"Today":new Date(`${day}T12:00:00`).toLocaleDateString(undefined,{weekday:"short"})}</strong><span>${escapeHtml(day)}</span><b>${fmt(d.temperature_2m_max?.[i])}°C</b><small>High</small><b class="forecast-low">${fmt(d.temperature_2m_min?.[i])}°C</b><small>Low</small><span class="forecast-rain">Rain ${fmt(d.precipitation_sum?.[i],0)} mm</span></article>`).join("");
}
function renderRisk(){
  const u=displayedUtci(), has=!!u, v=has?u.value:null, risk=has?riskName(v):"Unavailable";
  $("wardTotal").textContent=has?"1":"0"; $("wardHigh").textContent=has&&v>=32?"1":"0";
  $("wardProgress").style.width=has&&v>=32?"100%":"0%";
  $("riskScore").textContent=has?Math.round(Math.max(0,Math.min(100,(v/50)*100))):"--";
  $("riskGauge").querySelector(".gauge-inner span").textContent=state.demoMode?"SAMPLE SCORE":"RISK SCORE";
  $("overallRisk").textContent=risk; $("overallRisk").style.color=has?riskColor(risk):"#9eb1c4";
  const score=has?Math.max(0,Math.min(100,(v/50)*100)):0;
  $("riskGauge").style.background=`conic-gradient(${has?riskColor(risk):"#526477"} 0 ${score}%,#23364b ${score}% 100%)`;
  $("riskSummary").textContent=has?(state.demoMode?`SAMPLE ONLY: ${state.location.name} · ${u.category}. Demo score is illustrative, not a validated risk assessment.`:`${state.location.name}: ${u.category}. This is a location-level result, not a ward-wide assessment.`):"No validated UTCI result is available. Heat-risk score is withheld rather than estimated.";
  $("topAlertTitle").textContent=has&&v>=32?(state.demoMode?`SAMPLE DEMO ALERT · ${risk} heat stress`:`${risk} heat stress detected at selected location`):"Heat-risk status awaiting validated UTCI";
  $("topAlertText").textContent=has&&v>=32?(state.demoMode?`Illustrative UTCI ${fmt(v)}°C · ${adviceFor(v)} This is not an official warning.`:adviceFor(v)):"Select a location and connect validated UTCI inputs to generate heat-risk alerts.";
  renderAlerts();
}
function adviceFor(v){
  if(v>=46)return "Extreme heat stress: avoid outdoor exposure where possible, move to a cool indoor place, drink water regularly and follow local emergency/public-health advice.";
  if(v>=38)return "Very strong heat stress: avoid strenuous outdoor activity, seek shade or a cool place, drink water regularly and check on vulnerable people.";
  if(v>=32)return "Strong heat stress: reduce prolonged outdoor exertion, take frequent shaded breaks and maintain access to drinking water.";
  if(v>=26)return "Moderate heat stress: stay hydrated, use shade and plan breaks during outdoor activity.";
  return "No heat-stress warning threshold is currently reached. Continue normal heat-safety practices.";
}
function renderSelected(){
  $("selectedWard").textContent=state.location.name;
  $("mapLocationLabel").textContent=state.location.name;
  const w=state.weather, u=displayedUtci();
  $("selectedRisk").textContent=u?(state.demoMode?`SAMPLE · ${riskName(u.value).toUpperCase()}`:riskName(u.value).toUpperCase()):"UTCI UNAVAILABLE";
  $("selectedRisk").className=`risk-label ${u?riskClass(u.value):"moderate-label"}`;
  $("selectedUtci").textContent=u?`${fmt(u.value)} °C`:"Not calculated";
  $("selectedTemp").textContent=w?`${fmt(w.temperature)} °C`:"-- °C";
  $("selectedHumidity").textContent=w?`${fmt(w.humidity,0)} %`:"-- %";
  $("selectedWind").textContent=w?`${fmt(w.windKmh)} km/h`:"-- km/h";
  $("selectedAdvice").textContent=u?(state.demoMode?`SAMPLE DEMO ONLY · ${adviceFor(u.value)}`:adviceFor(u.value)):"Weather conditions are shown, but no heat-risk classification can be issued until validated UTCI is available.";
  $("selectedDataNote").textContent=state.demoMode?"Sample UTCI and risk level · illustrative only; not derived from this location's weather.":state.source==="cached"?`Saved weather from ${new Date(state.updatedAt).toLocaleString()}; not live.`:state.source==="live"?`Weather updated ${new Date(state.updatedAt).toLocaleString()}.`:"No weather data.";
}
function initMap(){
  if(!window.L||state.map)return;
  state.map=L.map("heatMap",{scrollWheelZoom:true}).setView([state.location.latitude,state.location.longitude],11);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png",{attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',maxZoom:19}).addTo(state.map);
  state.map.on("click",async e=>{
    const loc={name:`Selected map location (${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)})`,latitude:e.latlng.lat,longitude:e.latlng.lng};
    await chooseLocation(loc);
  });
  updateMapMarker(); setTimeout(()=>state.map.invalidateSize(),250);
}
function updateMapMarker(){
  if(!state.map)return;
  if(state.marker)state.marker.remove();
  state.marker=L.marker([state.location.latitude,state.location.longitude]).addTo(state.map).bindPopup(`<strong>${escapeHtml(state.location.name)}</strong><br/>Selected monitoring location`);
  state.sampleZones.forEach(zone=>zone.remove()); state.sampleZones=[];
  if(state.demoMode)state.sampleZones=DEMO.zones.map(z=>{const risk=riskName(z.value),color=riskColor(risk);return L.circle([state.location.latitude+z.lat,state.location.longitude+z.lng],{radius:620,color,weight:3,fillColor:color,fillOpacity:.48,interactive:true}).addTo(state.map).bindTooltip(`${z.name} · ${fmt(z.value)}°C · ${risk.toUpperCase()}`,{permanent:true,direction:"center",className:"sample-zone-label"}).bindPopup(`<strong style="color:${color}">${z.name} · ${risk.toUpperCase()} RISK</strong><br>Sample UTCI: ${fmt(z.value)}°C<br>${category(z.value)}<br><small>Illustrative demo value only. Not measured or an official zone.</small>`);});
  state.map.setView([state.location.latitude,state.location.longitude],Math.max(state.map.getZoom(),11));
}
async function chooseLocation(loc){
  state.location=loc; updateMapMarker(); renderSelected();
  try{await fetchWeatherForLocation(loc); renderSelected(); checkAndCreateAlert(true); toast(`Weather loaded for ${loc.name}.`);}
  catch(e){console.warn(e);toast(e.message);}
}
function createAlert(){
  if(state.demoMode){toast(`SAMPLE DEMO ALERT: illustrative ${fmt(DEMO.utci)}°C strong heat stress. Not an official warning.`);return true;}
  if(!state.utci){toast("No alert generated: a validated UTCI result is not available for this location.");return false;}
  const v=state.utci.value; if(v<32){toast(`No heat warning threshold reached at ${state.location.name}.`);return false;}
  const key=`${state.location.latitude.toFixed(3)}|${state.location.longitude.toFixed(3)}|${Math.floor(v)}|${new Date().toISOString().slice(0,13)}`;
  if(state.alerts.some(a=>a.key===key)){toast("A current alert already exists for this location.");return false;}
  const a={key,location:state.location.name,value:v,risk:riskName(v),advice:adviceFor(v),createdAt:new Date().toISOString()};
  state.alerts.unshift(a); state.alerts=state.alerts.slice(0,30); saveAlerts(); renderAlerts();
  toast(`${a.risk} heat-stress alert created for ${a.location}.`);
  if("Notification" in window && Notification.permission==="granted")new Notification(`HeatWatch: ${a.risk} heat stress`,{body:`${a.location} · UTCI ${fmt(v)}°C. ${a.advice}`});
  return true;
}
function checkAndCreateAlert(showNoAlert=false){
  if(state.demoMode){createAlert();}
  else if(state.utci&&state.utci.value>=32)createAlert();
  else if(showNoAlert)toast(state.utci?"No heat warning threshold reached for this location.":"Location selected. A validated UTCI service is required before a heat warning can be issued.");
}
function saveAlerts(){try{localStorage.setItem(CONFIG.alertKey,JSON.stringify(state.alerts));}catch(e){}}
function loadAlerts(){try{state.alerts=JSON.parse(localStorage.getItem(CONFIG.alertKey)||"[]");}catch(e){state.alerts=[];}}
function renderAlerts(){
  const list=$("alertsList"); if(!list)return; list.innerHTML="";
  if(state.demoMode){const el=document.createElement("article");el.className="alert-item demo-alert";el.innerHTML=`<div class="alert-severity"></div><div><h4>SAMPLE DEMO ALERT · Strong heat stress · ${escapeHtml(state.location.name)}</h4><p>Illustrative UTCI: ${fmt(DEMO.utci)}°C. ${escapeHtml(adviceFor(DEMO.utci))} This is sample content only, not an official public warning.</p><small>Presentation example · not a live alert</small></div>`;list.appendChild(el);}
  const active=state.alerts;
  if(!active.length&&!state.demoMode)list.innerHTML='<div class="empty-state">No validated heat-risk alerts have been generated.</div>';
  active.forEach(a=>{const el=document.createElement("article");el.className=`alert-item ${a.value>=46?"extreme-alert":""}`;
    el.innerHTML=`<div class="alert-severity"></div><div><h4>${escapeHtml(a.risk)} heat-stress alert · ${escapeHtml(a.location)}</h4><p>Validated UTCI: ${fmt(a.value)}°C. ${escapeHtml(a.advice)}</p><small>${new Date(a.createdAt).toLocaleString()}</small></div>`;list.appendChild(el);});
  const count=active.length+(state.demoMode?1:0); ["activeAlertCount","highAlertCount","smsCount","navAlertCount"].forEach(id=>$(id).textContent=count);
}
function openSampleAlert(){
  if(!state.demoMode)return;
  const dialog=$("sampleAlertDialog"); if(!dialog||dialog.open)return;
  $("sampleAlertLocation").textContent=state.location.name;
  if(typeof dialog.showModal==="function")dialog.showModal();
}
function makeChart(id,config){const c=$(id);if(!c||!window.Chart)return;if(state.charts[id])state.charts[id].destroy();state.charts[id]=new Chart(c,config);}
const chartOptions={responsive:true,maintainAspectRatio:false,plugins:{legend:{labels:{color:"#9eb1c4"}}},scales:{x:{ticks:{color:"#8095aa"},grid:{color:"#1b3045"}},y:{ticks:{color:"#8095aa"},grid:{color:"#1b3045"}}}};
function renderCharts(){
  const w=state.weather, h=w?.hourly, d=w?.daily;
  makeChart("temperatureChart",{type:"line",data:{labels:h?.time?.slice(0,24).map(x=>x.slice(11,16))||[],datasets:[{label:"Air temperature °C",data:h?.temperature_2m?.slice(0,24)||[],borderColor:"#ff963f",backgroundColor:"rgba(255,146,61,.16)",fill:true,tension:.3}]},options:chartOptions});
  makeChart("dailyChart",{type:"line",data:{labels:d?.time||[],datasets:[{label:"Maximum °C",data:d?.temperature_2m_max||[],borderColor:"#ff923d",tension:.3},{label:"Minimum °C",data:d?.temperature_2m_min||[],borderColor:"#5ba8ff",tension:.3}]},options:chartOptions});
  const u=displayedUtci(); makeChart("wardChart",{type:"bar",data:{labels:u?[state.demoMode?"Sample location":state.location.name]:[],datasets:[{label:state.demoMode?"Sample UTCI °C (illustrative)":"Validated UTCI °C",data:u?[u.value]:[],backgroundColor:u?[riskColor(riskName(u.value))]:[]}]},options:chartOptions});
  makeChart("utciChart",{type:"line",data:{labels:state.demoMode?["Sample demonstration"]:[],datasets:[{label:state.demoMode?"Sample UTCI °C (illustrative)":"Validated UTCI °C",data:state.demoMode?[DEMO.utci]:[],borderColor:"#ff5b5b",tension:.3}]},options:chartOptions});
}
function renderAll(){renderWeather();renderRisk();renderSelected();renderCharts();updateMapMarker();}
function showSection(id){const t=$(id);if(!t)return;document.querySelectorAll(".page-section").forEach(s=>s.classList.toggle("active",s.id===id));document.querySelectorAll(".nav-link").forEach(a=>a.classList.toggle("active",a.dataset.section===id));
  const titles={overview:"Heatwave Overview",heatmap:"Interactive Heat Risk Map",utci:"UTCI Monitoring",alerts:"Early Warning Centre",analytics:"Data Analytics","data-offline":"Data Sources & Offline CSV",precautions:"Safety Precautions"};$("pageTitle").textContent=titles[id]||"HeatWatch";
  if(id==="heatmap"){initMap();setTimeout(()=>state.map?.invalidateSize(),100);} if(id==="analytics")setTimeout(()=>Object.values(state.charts).forEach(c=>c.resize()),80);
  $("sidebar").classList.remove("open");$("mobileScrim").classList.remove("show");}
function bind(){
  document.querySelectorAll(".nav-link").forEach(a=>a.addEventListener("click",e=>{e.preventDefault();showSection(a.dataset.section);history.replaceState(null,"",`#${a.dataset.section}`);}));
  document.querySelectorAll("[data-go]").forEach(a=>a.addEventListener("click",e=>{e.preventDefault();showSection(a.dataset.go);history.replaceState(null,"",`#${a.dataset.go}`);}));
  $("menuBtn").addEventListener("click",()=>{$("sidebar").classList.add("open");$("mobileScrim").classList.add("show");});
  $("mobileScrim").addEventListener("click",()=>{$("sidebar").classList.remove("open");$("mobileScrim").classList.remove("show");});
  $("refreshBtn").addEventListener("click",()=>refreshCurrent());
  $("resetMapBtn").addEventListener("click",()=>state.map?.setView([state.location.latitude,state.location.longitude],11));
  $("notifySelectedBtn").addEventListener("click",()=>checkAndCreateAlert(true));
  $("closeSampleAlert").addEventListener("click",()=>$("sampleAlertDialog").close());
  $("viewSampleMap").addEventListener("click",()=>{$("sampleAlertDialog").close();showSection("heatmap");history.replaceState(null,"","#heatmap");});
  $("demoModeToggle").addEventListener("click",()=>{state.demoMode=!state.demoMode;renderAll();$("demoModeToggle").textContent=state.demoMode?"Turn sample demo off":"Turn sample demo on";document.querySelector(".demo-notice").classList.toggle("demo-disabled",!state.demoMode);toast(state.demoMode?"Sample demo mode on. Values are illustrative only.":"Sample mode off. Only validated UTCI results can trigger risk warnings.");});
  $("clearAlertsBtn").addEventListener("click",()=>{state.alerts=[];saveAlerts();renderAlerts();toast("Alert history cleared.");});
  $("csvFileInput").addEventListener("change",e=>handleCsvImport(e.target.files[0]));
  $("downloadCsvTemplate").addEventListener("click",downloadCsvTemplate);
  $("clearCsvData").addEventListener("click",()=>{state.csvRows=[];localStorage.removeItem(CONFIG.csvKey);renderCsvRows();toast("Saved CSV readings cleared from this browser.");});
  $("locationSearchForm").addEventListener("submit",async e=>{e.preventDefault();const q=$("locationSearch").value.trim();if(!q)return;
    try{const results=await geocodePlace(q);if(results.length===1)await chooseLocation(results[0]);else showLocationChoices(results);}catch(err){toast(err.message);}});
}
function showLocationChoices(results){
  const old=$("locationChoices");if(old)old.remove();const box=document.createElement("div");box.id="locationChoices";box.className="location-choices";
  box.innerHTML=`<strong>Select a matching location</strong>${results.map((r,i)=>`<button type="button" data-choice="${i}">${escapeHtml(r.name)}</button>`).join("")}`;
  $("locationSearchForm").appendChild(box);box.querySelectorAll("[data-choice]").forEach(b=>b.addEventListener("click",async()=>{const loc=results[Number(b.dataset.choice)];box.remove();$("locationSearch").value=loc.name;await chooseLocation(loc);}));
}
async function refreshCurrent(){setConnection();if(!navigator.onLine){toast("Offline: displaying the last saved weather with its original update time.");return;}
  $("refreshBtn").textContent="…";try{await fetchWeatherForLocation(state.location);toast(`Weather refreshed for ${state.location.name}.`);}
  catch(e){console.warn(e);toast(e.message);}finally{$("refreshBtn").textContent="↻";}}
function startClock(){const tick=()=>$("clock").textContent=new Date().toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});tick();setInterval(tick,30000);}
async function boot(){bind();startClock();setConnection();loadAlerts();loadCsvRows();renderCsvRows();
  if(loadCache()){renderAll();setUpdated();}
  else {state.location=CONFIG.defaultLocation;$("currentLocationTitle").textContent="Weather Monitor";$("selectedWard").textContent="No location selected";renderAlerts();renderForecast(null);}
  const initial=(location.hash||"#overview").slice(1);showSection($(initial)?initial:"overview");
  openSampleAlert();
  if(navigator.onLine){try{await fetchWeatherForLocation(state.location);}catch(e){renderForecast(state.weather?.daily);toast("Weather could not be loaded. Search for a location or try again later.");}}
  window.addEventListener("online",()=>{setConnection();toast("Internet connection restored.");refreshCurrent();});
  window.addEventListener("offline",()=>{setConnection();toast("Offline mode: saved information remains available.");});
}
document.addEventListener("DOMContentLoaded",boot);
if("serviceWorker" in navigator&&(location.protocol==="https:"||location.hostname==="localhost"||location.hostname==="127.0.0.1"))window.addEventListener("load",()=>navigator.serviceWorker.register("./service-worker.js").catch(console.warn));
