from typing import Literal, get_args

WorkshopMaterial = Literal["PVC", "ALU", "ACIER", "VOLET_ROULANT"]
WORKSHOP_MATERIALS = get_args(WorkshopMaterial)
