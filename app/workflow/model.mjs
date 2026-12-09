import {roles as roleTasks} from './roles.mjs';
import {loadRolePolicy} from './role-policy.mjs';
import './model-transport.js';

export async function callRole({role,task,input},config) {
  const policy = await loadRolePolicy(role,task===roleTasks.director.closeRead||task===roleTasks.director.extract);
  return globalThis.ResearchModelTransport.requestRole(task,input,config,policy);
}
