import enum


class UserRole(str, enum.Enum):
    ADM_MASTER = "ADM_MASTER"
    ADM = "ADM"
    FUNCIONARIO = "FUNCIONARIO"
    TOTEM = "TOTEM"


class SalaryType(str, enum.Enum):
    MONTHLY = "MONTHLY"
    HOURLY = "HOURLY"


class PunchType(str, enum.Enum):
    ENTRADA = "ENTRADA"
    SAIDA_INTERVALO = "SAIDA_INTERVALO"
    RETORNO_INTERVALO = "RETORNO_INTERVALO"
    SAIDA = "SAIDA"


class AuthMethod(str, enum.Enum):
    FACIAL = "FACIAL"
    PIN = "PIN"


class AdjustmentAction(str, enum.Enum):
    ADD_MISSING = "ADD_MISSING"
    OVERRIDE_TIME = "OVERRIDE_TIME"
    DISREGARD = "DISREGARD"


class DailySummaryStatus(str, enum.Enum):
    COMPLETE = "COMPLETE"
    INCOMPLETE = "INCOMPLETE"
    ABSENT = "ABSENT"
    DAY_OFF = "DAY_OFF"
    JUSTIFIED = "JUSTIFIED"
