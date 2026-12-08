IDENTIFICATION DIVISION.
PROGRAM-ID. AMORTIZE.
*> Loan amortization schedule with constant monthly payments (annuity), the
*> way French banks amortize consumer and mortgage loans.
*> Args: principal (at most 2 decimals), annualRate (e.g. 0.06), months.
*> Prints one "month,payment,interest,capital,balance" line per month.
*>   r       = annualRate / 12, rounded to 20 decimals
*>   d       = (1 + r) ^ -months, by successive divisions rounded to 30
*>             decimals (never overflows, even over 1200 months)
*>   payment = principal * r / (1 - d) rounded to cents; principal / months
*>             when the rate is zero
*> Each month: interest = balance * r rounded to cents, capital = payment -
*> interest. The last month repays the remaining balance exactly, so the
*> schedule always ends at zero. Rounding is half up (amounts are positive).
ENVIRONMENT DIVISION.
DATA DIVISION.
WORKING-STORAGE SECTION.
01  WS-A1            PIC X(32).
01  WS-A2            PIC X(32).
01  WS-A3            PIC X(32).
01  WS-PRINCIPAL     PIC S9(13)V99.
01  WS-RATE-Y        PIC 9V9(6).
01  WS-MONTHS        PIC 9(4) COMP-5.
01  WS-RATE-M        PIC 9V9(20).
01  WS-ONE-PLUS-R    PIC 9V9(20).
01  WS-DISCOUNT      PIC 9V9(30).
01  WS-BALANCE       PIC S9(13)V99.
01  WS-CAPITAL       PIC S9(13)V99.
01  WS-INTEREST      PIC S9(13)V99.
01  WS-PAYMENT       PIC S9(13)V99.
01  WS-INSTALMENT    PIC S9(13)V99.
01  WS-I             PIC 9(4) COMP-5.
01  WS-OP            PIC -(13)9.99.
01  WS-OI            PIC -(13)9.99.
01  WS-OC            PIC -(13)9.99.
01  WS-OB            PIC -(13)9.99.
PROCEDURE DIVISION.
    ACCEPT WS-A1 FROM ARGUMENT-VALUE
    ACCEPT WS-A2 FROM ARGUMENT-VALUE
    ACCEPT WS-A3 FROM ARGUMENT-VALUE
    MOVE FUNCTION NUMVAL(WS-A1) TO WS-PRINCIPAL
    MOVE FUNCTION NUMVAL(WS-A2) TO WS-RATE-Y
    MOVE FUNCTION NUMVAL(WS-A3) TO WS-MONTHS
    IF WS-PRINCIPAL <= 0 OR WS-MONTHS < 1
        DISPLAY "principal must be positive and months at least 1" UPON SYSERR
        MOVE 2 TO RETURN-CODE
        STOP RUN
    END-IF
    COMPUTE WS-RATE-M ROUNDED = WS-RATE-Y / 12
    IF WS-RATE-M = 0
        COMPUTE WS-INSTALMENT ROUNDED = WS-PRINCIPAL / WS-MONTHS
    ELSE
        COMPUTE WS-ONE-PLUS-R = 1 + WS-RATE-M
        MOVE 1 TO WS-DISCOUNT
        PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-MONTHS
            COMPUTE WS-DISCOUNT ROUNDED = WS-DISCOUNT / WS-ONE-PLUS-R
        END-PERFORM
        COMPUTE WS-INSTALMENT ROUNDED =
            WS-PRINCIPAL * WS-RATE-M / (1 - WS-DISCOUNT)
    END-IF
    MOVE WS-PRINCIPAL TO WS-BALANCE
    PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-MONTHS
        COMPUTE WS-INTEREST ROUNDED = WS-BALANCE * WS-RATE-M
        IF WS-I = WS-MONTHS
            MOVE WS-BALANCE TO WS-CAPITAL
        ELSE
            COMPUTE WS-CAPITAL = WS-INSTALMENT - WS-INTEREST
        END-IF
        COMPUTE WS-PAYMENT = WS-CAPITAL + WS-INTEREST
        COMPUTE WS-BALANCE = WS-BALANCE - WS-CAPITAL
        MOVE WS-PAYMENT TO WS-OP
        MOVE WS-INTEREST TO WS-OI
        MOVE WS-CAPITAL TO WS-OC
        MOVE WS-BALANCE TO WS-OB
        DISPLAY WS-I "," FUNCTION TRIM(WS-OP) "," FUNCTION TRIM(WS-OI) ","
                FUNCTION TRIM(WS-OC) "," FUNCTION TRIM(WS-OB)
    END-PERFORM
    STOP RUN.
