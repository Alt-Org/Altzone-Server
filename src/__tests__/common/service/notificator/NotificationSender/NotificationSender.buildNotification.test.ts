import { NotificationGroup } from '../../../../../common/service/notificator/enum/NotificationGroup.enum';
import { NotificationResource } from '../../../../../common/service/notificator/enum/NotificationResource.enum';
import { NotificationStatus } from '../../../../../common/service/notificator/enum/NotificationStatus.enum';
import MQTTConnector from '../../../../../common/service/notificator/MQTTConnector';
import NotificationSender from '../../../../../common/service/notificator/NotificationSender';

jest.mock('../../../../../common/service/notificator/MQTTConnector', () => ({
  getInstance: jest.fn(),
  publish: jest.fn(),
}));

const group = NotificationGroup.CLAN;
const groupId = 'my-testing-group';
const resource = NotificationResource.DAILY_TASK;
const resourceId = 'my-testing-resource';
const status = NotificationStatus.NEW;
const payload = {
  name: 'Some payload',
  points: 20,
};

const mockConnector = {
  getInstance: jest.fn(),
  publish: jest.fn(),
};

describe('NotificationSender.buildNotification() test suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (MQTTConnector.getInstance as jest.Mock).mockReturnValue(mockConnector);
  });

  it('Should call MQTTConnector.publish() with valid arguments', () => {
    mockConnector.publish.mockResolvedValue(undefined);

    NotificationSender.buildNotification()
      .addGroup(group, groupId)
      .addResource(resource, resourceId)
      .send(status, payload);

    expect(mockConnector.publish).toHaveBeenCalledWith(
      `/${group}/${groupId}/${resource}/${resourceId}/${status}`,
      JSON.stringify(payload),
    );
  });

  it('Should handle MQTT publishing failures', () => {
    mockConnector.publish.mockRejectedValue(
      new Error('MQTT publishing failed'),
    );

    expect(() => {
      NotificationSender.buildNotification()
        .addGroup(group, groupId)
        .addResource(resource, resourceId)
        .send(status, payload);
    }).not.toThrow();
  });
});
