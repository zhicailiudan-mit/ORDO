export function stewardReply(overrides = {}) {
  return JSON.stringify({posture:null,episode:null,steer:null,
    learningTarget:{action:'keep',target:null},hygiene:{flags:[],reopens:[]},evolution:null,...overrides});
}
export const targetReply = target => stewardReply({learningTarget:{action:target ? 'set' : 'clear',target}});
