import { ObjectId } from 'mongodb';
import BoxModule from '../../modules/box.module';
import BoxBuilderFactory from '../boxBuilderFactory';
import ClanModule from '../../../clan/modules/clan.module';
import ClanBuilderFactory from '../../../clan/data/clanBuilderFactory';
import { PackageRaceStatus } from '../../../../box/packageRace/enum/packageRaceStatus.enum';
import { SessionStage } from '../../../../box/enum/SessionStage.enum';
import { PACKAGE_RACE_MAX_DURATION_MS } from '../../../../box/consts/boxSessionConstants';

export type StartedBoxTeam = {
  name: string;
  taskPoints: number;
  battlePoints: number;
  targetPoints: number;
  memberCount: number;
};

export const raceStartedAt = new Date(Date.now() - 5 * 60 * 1000);
export const raceEndsAt = new Date(
  raceStartedAt.getTime() + PACKAGE_RACE_MAX_DURATION_MS,
);

let nameCounter = 0;
export const uniqueName = (prefix: string) => `${prefix}-${nameCounter++}`;

export const defaultTeams = (): StartedBoxTeam[] => [
  {
    name: uniqueName('blue'),
    taskPoints: 50,
    battlePoints: 100,
    targetPoints: 5460,
    memberCount: 13,
  },
  {
    name: uniqueName('red'),
    taskPoints: 20,
    battlePoints: 5,
    targetPoints: 5040,
    memberCount: 12,
  },
];

/**
 * Creates a box with a started session: clans with points and an active package race
 * which teams have the member count and target points locked at session start.
 *
 * @param teams teams to create
 *
 * @returns _id of the created box and a list of _ids of its clans.
 */
export async function createStartedBox(
  teams: StartedBoxTeam[] = defaultTeams(),
) {
  const boxModel = BoxModule.getBoxModel();
  const clanModel = ClanModule.getClanModel();

  const boxBuilder = BoxBuilderFactory.getBuilder('Box');
  const clanBuilder = ClanBuilderFactory.getBuilder('Clan');

  const box_id = new ObjectId();

  const clanIds: ObjectId[] = [];
  for (const team of teams) {
    const clan = await clanModel.create({
      ...clanBuilder
        .setName(team.name)
        .setPoints(team.taskPoints)
        .setBattlePoints(team.battlePoints)
        .setTargetPoints(team.targetPoints)
        .build(),
      box_id: box_id.toString(),
    } as any);
    clanIds.push(new ObjectId(clan!._id.toString()));
  }

  await boxModel.create({
    ...boxBuilder
      .setAdminPassword(uniqueName('password'))
      .setAdminProfileId(new ObjectId())
      .setAdminPlayerId(new ObjectId())
      .setSessionStage(SessionStage.TESTING)
      .setSessionResetTime(raceEndsAt.getTime())
      .setCreatedClan_ids(clanIds)
      .build(),
    _id: box_id,
    packageRace: {
      status: PackageRaceStatus.ACTIVE,
      startedAt: raceStartedAt,
      endsAt: raceEndsAt,
      endedAt: null,
      endReason: null,
      winnerTeamId: null,
      isTie: false,
      teams: teams.map((team, i) => ({
        team_id: clanIds[i],
        name: team.name,
        memberCount: team.memberCount,
        targetPoints: team.targetPoints,
        taskPoints: 0,
        battlePoints: 0,
      })),
    },
  });

  return { box_id: box_id.toString(), clanIds };
}

/**
 * Moves the end time of the box's package race to the past making it expire.
 *
 * @param box_id _id of the box with a package race.
 *
 * @returns the new endsAt of the package race.
 */
export async function expireRace(box_id: string) {
  const endsAt = new Date(Date.now() - 60 * 1000);
  await BoxModule.getBoxModel().updateOne(
    { _id: box_id },
    { 'packageRace.endsAt': endsAt },
  );

  return endsAt;
}

/**
 * Creates a box which session is not started yet.
 *
 * @returns _id of the created box.
 */
export async function createNotStartedBox() {
  const box = await BoxModule.getBoxModel().create(
    BoxBuilderFactory.getBuilder('Box')
      .setAdminPassword(uniqueName('password'))
      .setAdminProfileId(new ObjectId())
      .setAdminPlayerId(new ObjectId())
      .setSessionStage(SessionStage.PREPARING)
      .setCreatedClan_ids([])
      .build(),
  );

  return box._id.toString();
}
