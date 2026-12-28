import { GRAPH } from '../../api/src/answer/graph.ts';
import { residenceList } from '../../api/src/answer/residences.ts';
import { buildCampusMap, buildDestinations } from '../../api/src/map/campus.ts';

const { stops, routes } = buildCampusMap(GRAPH);
export const CAMPUS = JSON.parse(JSON.stringify({ stops, routes, destinations: buildDestinations(GRAPH), residences: residenceList() }));
