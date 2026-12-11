// A job's description and the rooms added to it: a room the description never
// mentions has no work until it is given some — nothing of the description is
// priced or painted in it.
const test = require('node:test');
const assert = require('node:assert');
const G = require('./surveyGeometry');

const LIVING = 'Alterations to a living room. Green wallpaper and new flooring';

test('which rooms a job description is about', () => {
  const cov = (brief, name, type) => G.briefCoverage(brief, { name, room_type: type }).covers;
  assert.equal(cov(LIVING, 'Kitchen', 'Kitchen'), 'other');
  assert.equal(G.briefCoverage(LIVING, { name: 'Kitchen' }).named, 'the living room');
  assert.equal(cov(LIVING, 'Lounge', ''), 'this');
  assert.equal(cov(LIVING, 'Front room', 'Living room'), 'this');
  assert.equal(cov('Skim and paint the kitchen-diner', 'Dining room', 'Dining room'), 'this');
  assert.equal(cov('New bathroom suite and tiling', 'En-suite', 'En-suite'), 'this');
  assert.equal(cov('New bathroom suite and tiling', 'Back bedroom', 'Bedroom'), 'other');
  // No room named, or the whole house: it covers every room.
  assert.equal(cov('Two coats throughout, new skirting', 'Kitchen', 'Kitchen'), 'all');
  assert.equal(cov('Rewire the whole house and refit the kitchen', 'Bedroom', 'Bedroom'), 'all');
  assert.equal(cov('Paint every room and the hall', 'Bedroom 2', 'Bedroom'), 'all');
  // A room that could be anything: can't tell.
  assert.equal(cov(LIVING, 'Room 3', 'Other'), 'unknown');
  assert.equal(cov('', 'Kitchen', 'Kitchen'), 'none');
  assert.equal(G.briefCoverage('Refit the kitchen and bathroom', { name: 'Hall' }).named, 'the kitchen and the bathroom');
});

test('MAX is told a room added to the job has no work yet, not to price the description in it', () => {
  const survey = { title: '12 Elm Road', brief: LIVING };
  const living = { name: 'Living room', room_type: 'Living room', length_m: 5, width_m: 4, height_m: 2.4, shape: 'rectangular', dims_source: 'stated' };
  const kitchen = { name: 'Kitchen', room_type: 'Kitchen', length_m: 4, width_m: 3, height_m: 2.4, shape: 'rectangular', dims_source: 'stated' };
  const text = G.describeJobForPricing(survey, [living, kitchen]);
  assert.match(text, /ROOM SURVEY: Kitchen[\s\S]*Work in this room: none given yet\. The job description is about the living room, not this room — do not price that work here/);
  assert.match(text, /No work given yet for Kitchen: the description above is about the living room, so do not price its work in that room/);
  assert.doesNotMatch(text.split('ROOM SURVEY: Kitchen')[0], /none given yet/, 'the living room itself is not flagged');
  // Once the kitchen has its own work, it is priced as that.
  const withWork = G.describeJobForPricing(survey, [living, { ...kitchen, work_wanted: 'New units and worktops, tile the splashback' }]);
  assert.match(withWork, /Work in this room \(part of the job above[^)]*\): New units and worktops/);
  assert.doesNotMatch(withWork, /No work given yet/);
});
