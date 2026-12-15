import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { BoxService } from './box.service';
import { NoAuth } from '../auth/decorator/NoAuth.decorator';
import { UniformResponse } from '../common/decorator/response/UniformResponse';
import BoxCreator from './boxCreator';
import BoxAuthHandler from './auth/BoxAuthHandler';
import { CreatedBoxDto } from './dto/createdBox.dto';
import { ModelName } from '../common/enum/modelName.enum';
import { CreateBoxDto } from './dto/createBox.dto';
import { IncludeQuery } from '../common/decorator/param/IncludeQuery.decorator';
import { _idDto } from '../common/dto/_id.dto';
import { publicReferences } from './schemas/box.schema';
import { IsGroupAdmin } from './auth/decorator/IsGroupAdmin';
import { BoxUser } from './auth/BoxUser';
import { LoggedUser } from '../common/decorator/param/LoggedUser.decorator';
import { BoxAuthGuard } from './auth/boxAuth.guard';
import SessionStarterService from './sessionStarter/sessionStarter.service';
import ApiResponseDescription from '../common/swagger/response/ApiResponseDescription';
import { BoxDto } from './dto/box.dto';
import { ConfigureBoxDto } from './dto/configureBox.dto';
import { ObjectId } from 'mongodb';
import { CreateGroupAdminDto } from './groupAdmin/dto/createGroupAdmin.dto';
import { InjectModel } from '@nestjs/mongoose';
import { GroupAdmin } from './groupAdmin/groupAdmin.schema';
import { Model } from 'mongoose';
import BasicService from '../common/service/basicService/BasicService';
import { NoBoxIdFilter } from './auth/decorator/NoBoxIdFilter.decorator';
import { Authorize } from '../authorization/decorator/Authorize';
import { Action } from '../authorization/enum/action.enum';
import { BoxTestingSessionGuard } from './auth/boxTestingSession.guard';
import { TokensDto } from '../auth/dto/tokens.dto';
import { PackageRaceService } from './packageRace/packageRace.service';
import { BoxSessionCleanupService } from './sessionCleanup/boxSessionCleanup.service';

@Controller('box')
@UseGuards(BoxAuthGuard, BoxTestingSessionGuard)
export class BoxController {
  public constructor(
    @InjectModel(GroupAdmin.name) public readonly groupModel: Model<GroupAdmin>,
    private readonly service: BoxService,
    private readonly boxCreator: BoxCreator,
    private readonly authHandler: BoxAuthHandler,
    private readonly sessionStarter: SessionStarterService,
    private readonly packageRaceService: PackageRaceService,
    private readonly sessionCleanup: BoxSessionCleanupService,
  ) {
    this.adminBasicService = new BasicService(groupModel);
  }

  private readonly adminBasicService: BasicService;

  /**
   * Create a testing box.
   *
   * @remarks Create a testing box.
   *
   * Notice that in order to create the testing box a group admin password need to be obtained from backend team
   */
  @ApiResponseDescription({
    success: {
      status: 201,
      dto: CreatedBoxDto,
      modelName: ModelName.BOX,
    },
    errors: [400, 404],
    hasAuth: false,
  })
  @NoAuth()
  @Post()
  @NoBoxIdFilter()
  @UniformResponse(ModelName.BOX, CreatedBoxDto)
  async createBox(@Body() body: CreateBoxDto) {
    const [createdBox, errors] = await this.boxCreator.createBox(body);
    if (errors) return [null, errors];

    const [tokenData, tokenErrors] = await this.authHandler.getGroupAdminToken({
      box_id: createdBox._id.toString(),
      player_id: createdBox.adminPlayer_id.toString(),
      profile_id: createdBox.adminProfile_id.toString(),
    });
    if (tokenErrors) return [null, tokenErrors];

    return [
      {
        ...createdBox,
        ...tokenData,
      },
      null,
    ];
  }

  /**
   * Admin sign in
   *
   * @remarks Checks that admin Profile and Player exist, returns accessToken
   */
  @ApiResponseDescription({
    success: {
      status: 201,
      dto: TokensDto,
      modelName: ModelName.BOX,
    },
    errors: [400, 404],
    hasAuth: false,
  })
  @NoAuth()
  @NoBoxIdFilter()
  @UniformResponse(ModelName.BOX, TokensDto)
  @Post('admin/signIn')
  async signIn(@Body() body: CreateBoxDto) {
    const [box, errors] = await this.service.readAdminBox(body);
    if (errors) return [null, errors];

    const [tokenData, tokenErrors] = await this.authHandler.getGroupAdminToken({
      box_id: box._id.toString(),
      player_id: box.adminPlayer_id.toString(),
      profile_id: box.adminProfile_id.toString(),
    });
    if (tokenErrors) return [null, tokenErrors];

    return tokenData;
  }

  /**
   * Update box configuration.
   *
   * @remarks Update box configuration.
   */
  @ApiResponseDescription({
    success: {
      status: 204,
    },
    errors: [400, 401, 404],
    hasAuth: true,
  })
  @IsGroupAdmin()
  @UniformResponse()
  @Patch()
  async configureBox(
    @Body() body: ConfigureBoxDto,
    @LoggedUser() user: BoxUser,
  ) {
    const [_, err] = await this.service.updateOneById({
      _id: new ObjectId(user.box_id),
      ...body,
    });
    if (err) return [null, err];
  }

  /**
   * Reset testing box.
   *
   * @remarks Reset testing box data, which means removing all the data created during the testing session and returning the box state to the PREPARING stage.
   * For more information refer to the testing box documentation.
   *
   * Notice that only box admin can do the action.
   */
  @ApiResponseDescription({
    success: {
      status: 204,
    },
    errors: [401, 403, 404],
  })
  @Put('reset')
  @UniformResponse()
  @IsGroupAdmin()
  async resetTestingSession(@LoggedUser() user: BoxUser) {
    const [, errors] = await this.sessionCleanup.resetSession(user.box_id);
    if (errors) return [null, errors];
  }

  /**
   * Delete box data.
   *
   * @remarks Delete box data associated with the logged-in user.
   *
   * Notice that the box can be removed only by the box admin.
   */
  @ApiResponseDescription({
    success: {
      status: 204,
    },
    errors: [401, 403, 404],
  })
  @Delete()
  @IsGroupAdmin()
  @UniformResponse()
  async deleteBoxAndAdmin(@LoggedUser() user: BoxUser) {
    const [, errors] = await this.sessionCleanup.deleteSession(user.box_id);
    if (errors) return [null, errors];
  }

  /**
   * Start testing session
   *
   * @remarks Endpoint for starting testing session.
   *
   * Notice that only box admin can start a testing session.
   *
   * Notice that the minimum box data should be initialized at the moment of starting of testing session. That data is at least 2 tester accounts added.
   */
  @ApiResponseDescription({
    success: {
      status: 204,
    },
    errors: [401, 403, 404],
  })
  @Post('/start')
  @UniformResponse(ModelName.BOX)
  @IsGroupAdmin()
  async startTestingSession(@LoggedUser() user: BoxUser) {
    const [, errors] = await this.sessionStarter.start(user.box_id);
    if (errors) return [null, errors];

    await this.packageRaceService.publishRaceStarted(user.box_id);
  }

  /**
   * Create a group admin. The endpoint for time of development only
   *
   * @remarks Create a group admin.
   *
   * The group admin is required in order to use the endpoints starting with "/box",
   * i.e. for box initialization or changing its settings. Read the docs for more info.
   */
  @ApiResponseDescription({
    success: {
      status: 204,
    },
    errors: [400, 409],
    hasAuth: false,
  })
  @Post('/createAdmin')
  @NoAuth()
  @NoBoxIdFilter()
  @UniformResponse()
  public async createAdmin(@Body() body: CreateGroupAdminDto) {
    const [, creationErrors] = await this.adminBasicService.createOne(body);

    if (creationErrors) return [null, creationErrors];
  }

  /**
   * Get all Admins boxes.
   *
   * @remarks Endpoint for getting all boxes data
   */
  @ApiResponseDescription({
    success: {
      dto: BoxDto,
      modelName: ModelName.BOX,
      returnsArray: true,
    },
    errors: [401, 403, 404],
  })
  @Get('/')
  @IsGroupAdmin()
  @UniformResponse(ModelName.BOX)
  public getAll(@LoggedUser() user: BoxUser) {
    return this.service.readAll({
      filter: { adminProfile_id: new ObjectId(user.profile_id) },
    });
  }

  /**
   * Get box by _id.
   *
   * @remarks Endpoint for getting box data by its _id
   */
  @ApiResponseDescription({
    success: {
      dto: BoxDto,
      modelName: ModelName.BOX,
    },
    errors: [401, 403, 404],
  })
  @Get('/:_id')
  @IsGroupAdmin()
  @Authorize({ action: Action.read, subject: BoxDto })
  @UniformResponse(ModelName.BOX)
  public getOne(
    @Param() param: _idDto,
    @IncludeQuery(publicReferences as any) includeRefs: ModelName[],
  ) {
    return this.service.readOneById(param._id, { includeRefs });
  }

  /**
   * Delete box by _id. The endpoint for time of development only
   *
   * @remarks Endpoint for deleting a box by _id
   */
  @ApiResponseDescription({
    success: {
      status: 204,
    },
    errors: [404],
    hasAuth: false,
  })
  @Delete('/:_id')
  @NoBoxIdFilter()
  @NoAuth()
  @UniformResponse(ModelName.BOX)
  async deleteBox(@Param() param: _idDto) {
    const [, errors] = await this.sessionCleanup.deleteSession(param._id);

    if (errors) return [null, errors];
  }
}
