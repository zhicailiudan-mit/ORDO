const object = properties => ({ type:'object', properties, required:Object.keys(properties), additionalProperties:false });
const text = maxLength => ({ type:'string', minLength:1, maxLength });
export const postureSchema = object({ layer:{type:'string',enum:['overview','mechanism','local','skeleton','concept']}, assumed:text(80) });
export const episodeSchema = object({ kind:{type:'string',enum:['mismatch','shift','transfer']}, reason:text(120) });
const line = (v, max) => typeof v === 'string' && v.trim() && v.length <= max &&
  !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]|\[\[|\]\]/u.test(v);
const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k=>Object.hasOwn(v,k));
export function validatePosture(posture, episode) {
  return {
    ...(exact(posture,['layer','assumed']) && postureSchema.properties.layer.enum.includes(posture.layer) &&
      line(posture.assumed,80) && !/\b(?:clarify|followup|follow-up|continue)\b/iu.test(posture.assumed) &&
      {turnState:{layer:posture.layer,assumed:posture.assumed.trim()}}),
    ...(exact(episode,['kind','reason']) && episodeSchema.properties.kind.enum.includes(episode.kind) && line(episode.reason,120) &&
      {episode:{kind:episode.kind,reason:episode.reason.trim()}}),
  };
}
