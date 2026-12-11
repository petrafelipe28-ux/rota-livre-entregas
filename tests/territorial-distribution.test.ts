import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestTerritorialDriver, type TerritorialCandidate } from '../src/lib/territorial-distribution';

const principal: TerritorialCandidate = {operationalId:'MOT-001',profileId:'account-1',activeProfile:true,priority:1,available:true,assignedStops:5,remainingStops:null,remainingCents:null};
const additional: TerritorialCandidate = {operationalId:'MOT-002',profileId:'account-2',activeProfile:true,priority:2,available:true,assignedStops:2,remainingStops:null,remainingCents:null};
const base = {risk:false,routeCount:1,deliveryCents:1500,candidates:[principal,additional]};

test('equilibra por quantidade de entregas e desempata pela prioridade', () => {
  assert.deepEqual(suggestTerritorialDriver(base),{status:'suggested',operationalId:'MOT-002',profileId:'account-2'});
  assert.equal((suggestTerritorialDriver({...base,candidates:[principal,{...additional,assignedStops:5}]}) as {operationalId:string}).operationalId,'MOT-001');
});

test('aplica disponibilidade confirmada, conta vinculada e limites existentes', () => {
  assert.equal((suggestTerritorialDriver({...base,candidates:[principal,{...additional,available:false}]}) as {operationalId:string}).operationalId,'MOT-001');
  assert.equal((suggestTerritorialDriver({...base,candidates:[principal,{...additional,remainingCents:1499}]}) as {operationalId:string}).operationalId,'MOT-001');
  assert.deepEqual(suggestTerritorialDriver({...base,candidates:[{...principal,available:null},{...additional,profileId:null}]}),{status:'review',reason:'no_available_driver'});
  assert.deepEqual(suggestTerritorialDriver({...base,candidates:[{...principal,remainingStops:0},{...additional,activeProfile:false}]}),{status:'review',reason:'no_available_driver'});
});

test('mantém risco, conflitos, ausência de rota e valor desconhecido para revisão', () => {
  assert.deepEqual(suggestTerritorialDriver({...base,risk:true}),{status:'review',reason:'risk'});
  assert.deepEqual(suggestTerritorialDriver({...base,routeCount:2}),{status:'review',reason:'route_conflict'});
  assert.deepEqual(suggestTerritorialDriver({...base,routeCount:0}),{status:'review',reason:'no_route'});
  assert.deepEqual(suggestTerritorialDriver({...base,deliveryCents:null}),{status:'review',reason:'unknown_load'});
});
