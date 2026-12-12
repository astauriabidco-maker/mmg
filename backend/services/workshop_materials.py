from typing import Literal, get_args

WorkshopMaterial = Literal["PVC", "ALU", "ACIER"]
WORKSHOP_MATERIALS = get_args(WorkshopMaterial)
