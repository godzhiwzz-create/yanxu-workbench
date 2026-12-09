import {mandateWidgets} from './mandates.mjs';
import {directionWidgets} from './direction.mjs';
import {jobWidgets} from './jobs.mjs';
import {environmentWidgets} from './environment.mjs';
import {dispatchWidgets} from './dispatch.mjs';
import {agentWidgets} from './agent.mjs';
import {taskWidgets} from './tasks.mjs';

// Installed first-party extensions in display order.
export const widgetProviders=[directionWidgets,mandateWidgets,jobWidgets,environmentWidgets,dispatchWidgets,taskWidgets,agentWidgets];
