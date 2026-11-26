"""Classify public metadata without claiming that untested geometry can convert."""
import re


def preparation_status(ship_type, graphic):
    if not isinstance(ship_type.get('graphic_id'), int):
        return dict(status='unavailable', reason='CCP provides no graphics reference for this type.')
    dna=graphic.get('sof_dna')
    if not dna:
        return dict(status='unavailable', reason='CCP provides no SOF model assembly reference for this type.')
    if '?' in dna or ';' in dna:
        return dict(status='unsupported', reason='This ship uses material or pattern overrides that need an additional converter adapter.')
    if not re.fullmatch(r'[a-zA-Z0-9_:\-]+',dna):
        return dict(status='unsupported', reason='This SOF assembly format needs an additional converter adapter.')
    return dict(status='unverified', reason='Model reference found. Geometry and materials will be checked during preparation.')
