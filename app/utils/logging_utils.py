"""
Structured logging setup for VoxForm.
"""

import logging
import sys


def get_logger(name: str) -> logging.Logger:
    """Return a logger configured with a standard stream handler."""
    logger = logging.getLogger(name)
    if not logger.handlers:
        handler = logging.StreamHandler(sys.stdout)
        handler.setFormatter(
            logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
        )
        logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    return logger
