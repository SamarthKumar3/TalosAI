from talos.errors import TalosError

MAX_QUEUED_MESSAGES = 3


class SteeringInputError(TalosError):
    code = "invalid_steering_input"
