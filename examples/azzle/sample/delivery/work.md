```python
def is_leap(year):
    """
    Determine if a given year is a leap year in the Gregorian calendar.
    
    A year is a leap year if:
    1. It is divisible by 4, AND
    2. If it is divisible by 100, it must also be divisible by 400.
    
    >>> is_leap(2000)
    True
    >>> is_leap(1900)
    False
    >>> is_leap(2020)
    True
    """
    if year % 4 != 0:
        return False
    elif year % 100 != 0:
        return True
    elif year % 400 != 0:
        return False
    else:
        return True
```