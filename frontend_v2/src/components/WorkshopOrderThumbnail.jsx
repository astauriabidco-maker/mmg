import React, { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import api from '../services/api';

export default function WorkshopOrderThumbnail({position}) {
 const [visual,setVisual]=useState(null);
 const [failed,setFailed]=useState(false);
 const [retry,setRetry]=useState(0);
 const id=position?.id;
 const source=position?.visual_url;
 useEffect(()=>{
  setVisual(null);setFailed(false);
  if(!source || !Number.isSafeInteger(Number(id)) || Number(id)<=0)return undefined;
  const controller=new AbortController();let objectUrl;
  (async()=>{try{
   const response=await api.get('/v2/workshop/positions/'+encodeURIComponent(id)+'/visual',{responseType:'blob',signal:controller.signal});
   if(controller.signal.aborted)return;
   if(!/^image\/(png|jpeg|webp|gif|avif|bmp)$/i.test(response.data.type))throw new Error('Image indisponible');
   objectUrl=URL.createObjectURL(response.data);setVisual(objectUrl);
  }catch{if(!controller.signal.aborted)setFailed(true);}})();
  return ()=>{controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
 },[id,source,retry]);
 return <div className="mmg-order-thumbnail">{visual&&!failed?<img src={visual} alt={'Croquis de la position '+position.reference} onError={()=>setFailed(true)}/>:<><ImageOff size={24} aria-hidden="true"/><span>{!source?'Aucun croquis disponible':failed?'Croquis indisponible':'Chargement du croquis…'}</span></>}{source&&failed&&<button type="button" onClick={()=>setRetry(value=>value+1)}>Réessayer le croquis</button>}</div>;
}
