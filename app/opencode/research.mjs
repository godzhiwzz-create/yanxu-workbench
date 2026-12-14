import {registerGoalTool} from './goal-runner.mjs';
import {registerDirectionTools} from './direction-tools.mjs';
import {registerResearchNotes} from './research-notes.mjs';
import { guardPeerCalls, registerDelegationTools } from './delegation-tools.mjs';
import { createToolServer } from './tool-server.mjs';
import {directorTools} from './tool-catalog.mjs';
import { registerReadingTools } from './reading-tools.mjs';
import { registerEvidenceTools } from './evidence-tools.mjs';
import { registerEnvironmentTools } from './environment-tools.mjs';
import { registerJobTools } from './workbench-jobs.mjs';
import {registerMandateReportTool} from './mandate-report.mjs';
import { registerExperimentTools } from './experiment-tools.mjs';
import { registerMaintenanceTool } from './maintenance.mjs';
import { registerWidgetTools } from './widget-tools.mjs';

// One project run owns the visible tools, execution order and citations supplied to its model.
export function projectTools(context) {
  context = {...context, invoke:guardPeerCalls(context.invoke)};
  const server = createToolServer({...context,activeTools:context.onDemand?directorTools(context):undefined});
  const {supplied} = server;
  registerDirectionTools(server,context);
  registerResearchNotes(server,context);
  registerGoalTool(server,context.goalCycle,context.project,context.manageGoal,context.refreshBackground,context.hostJobs);
  const openedSources = new Map();
  const reading = registerReadingTools(server, context, supplied, openedSources);
  registerEvidenceTools(server, context, supplied);
  const environment = registerEnvironmentTools(server, context, supplied);
  if (!context.reportOnly) {
    registerDelegationTools(server, environment, context);
    for (const worker of [environment.experimentServer, environment.resourceServer]) {
      // Let each worker take evidence through its own MCP connection and citation ledger.
      const work = {...context, question: undefined, note: worker.note};
      registerReadingTools(worker, work, worker.supplied, openedSources);
      registerEvidenceTools(worker, work, worker.supplied);
    }
  }
  registerJobTools(server,environment,context,supplied);
  registerMandateReportTool(server,context);
  const experiment = registerExperimentTools(server, context, environment);
  const inspectRecords = registerMaintenanceTool(server.directorTool, context,supplied);
  registerWidgetTools(server.directorTool, { project: context.project, save: context.save, supplied });
  return {
    ...experiment, ...environment, inspectRecords,
    log: server.log,
    supplied,
    serve: server.serve,
    runBatch: reading.runBatch,
    get batchRequest() {
      return reading.batchRequest;
    },
    get batchRequested() {
      return reading.batchRequested;
    }
  };
}
