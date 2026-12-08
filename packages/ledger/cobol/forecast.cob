IDENTIFICATION DIVISION.
PROGRAM-ID. FORECAST.
*> Reads the file given as first argument, one movement source per line:
*>   R,accountId,amount,dayOfMonth,nextDate   recurring payment, repeated
*>                                            monthly from nextDate
*>   E,accountId,amount,date                  one dated movement (a loan
*>                                            installment, for instance)
*> (dates YYYY-MM-DD) and an until-date (YYYY-MM-DD) as second argument.
*> Prints one "accountId|YYYY-MM,total" line per account per month up to the
*> until date (inclusive), sorted. Deterministic fixed-point arithmetic.
ENVIRONMENT DIVISION.
INPUT-OUTPUT SECTION.
FILE-CONTROL.
    SELECT REC-FILE ASSIGN TO WS-FILE-NAME
        ORGANIZATION IS LINE SEQUENTIAL.
DATA DIVISION.
FILE SECTION.
FD  REC-FILE.
01  REC-REC                     PIC X(512).
WORKING-STORAGE SECTION.
01  WS-FILE-NAME                PIC X(512).
01  WS-UNTIL                    PIC X(10).
01  WS-EOF                      PIC X VALUE "N".
01  WS-TAG                      PIC X.
01  WS-ACCT                     PIC X(64).
01  WS-AMT-STR                  PIC X(32).
01  WS-FIELD-4                  PIC X(16).
01  WS-NEXT                     PIC X(10).
01  WS-AMT                      PIC S9(12)V9(4).
01  WS-DAY                      PIC 9(2) COMP-5.
01  WS-Y                        PIC 9(4) COMP-5.
01  WS-M                        PIC 9(2) COMP-5.
01  WS-D8                       PIC 9(8).
01  WS-D                        PIC 9(2) COMP-5.
01  WS-KEY                      PIC X(80).
01  WS-OUT                      PIC -(15)9.9999.
01  WS-COUNT                    PIC 9(4) COMP-5 VALUE 0.
01  WS-I                        PIC 9(4) COMP-5.
01  KEY-TABLE.
    02  KEY-ENTRY OCCURS 0 TO 5000 TIMES DEPENDING ON WS-COUNT
                  ASCENDING KEY IS K-KEY.
        03  K-KEY               PIC X(80).
        03  K-TOTAL             PIC S9(15)V9(4) VALUE 0.
PROCEDURE DIVISION.
    ACCEPT WS-FILE-NAME FROM ARGUMENT-VALUE
    ACCEPT WS-UNTIL FROM ARGUMENT-VALUE
    OPEN INPUT REC-FILE
    PERFORM UNTIL WS-EOF = "Y"
        READ REC-FILE
            AT END MOVE "Y" TO WS-EOF
            NOT AT END PERFORM HANDLE-REC
        END-READ
    END-PERFORM
    CLOSE REC-FILE
    IF WS-COUNT > 1
        SORT KEY-ENTRY ASCENDING KEY K-KEY
    END-IF
    PERFORM VARYING WS-I FROM 1 BY 1 UNTIL WS-I > WS-COUNT
        MOVE K-TOTAL(WS-I) TO WS-OUT
        DISPLAY FUNCTION TRIM(K-KEY(WS-I)) "," FUNCTION TRIM(WS-OUT)
    END-PERFORM
    STOP RUN.

HANDLE-REC.
    MOVE SPACES TO WS-TAG WS-ACCT WS-AMT-STR WS-FIELD-4 WS-NEXT
    UNSTRING REC-REC DELIMITED BY ","
        INTO WS-TAG WS-ACCT WS-AMT-STR WS-FIELD-4 WS-NEXT
    EVALUATE WS-TAG
        WHEN "R"
            MOVE FUNCTION NUMVAL(WS-AMT-STR) TO WS-AMT
            MOVE FUNCTION NUMVAL(WS-FIELD-4) TO WS-DAY
            PERFORM UNTIL WS-NEXT > WS-UNTIL
                PERFORM ADD-TO-KEY
                PERFORM ADVANCE-NEXT
            END-PERFORM
        WHEN "E"
            MOVE FUNCTION NUMVAL(WS-AMT-STR) TO WS-AMT
            MOVE WS-FIELD-4(1:10) TO WS-NEXT
            IF WS-NEXT NOT > WS-UNTIL
                PERFORM ADD-TO-KEY
            END-IF
        WHEN OTHER
            CONTINUE
    END-EVALUATE.

*> Adds WS-AMT to the "account|YYYY-MM" total of WS-ACCT and WS-NEXT.
ADD-TO-KEY.
    MOVE SPACES TO WS-KEY
    STRING FUNCTION TRIM(WS-ACCT) DELIMITED BY SIZE
           "|" DELIMITED BY SIZE
           WS-NEXT(1:7) DELIMITED BY SIZE
           INTO WS-KEY
    MOVE 0 TO WS-I
    PERFORM UNTIL WS-I >= WS-COUNT
               OR FUNCTION TRIM(WS-KEY) = FUNCTION TRIM(K-KEY(WS-I + 1))
        ADD 1 TO WS-I
    END-PERFORM
    IF WS-I >= WS-COUNT
        IF WS-COUNT >= 5000
            DISPLAY "too many account-months (max 5000)" UPON SYSERR
            MOVE 2 TO RETURN-CODE
            STOP RUN
        END-IF
        ADD 1 TO WS-COUNT
        MOVE WS-KEY TO K-KEY(WS-COUNT)
        MOVE 0 TO K-TOTAL(WS-COUNT)
    END-IF
    ADD WS-AMT TO K-TOTAL(WS-I + 1) ON SIZE ERROR
        DISPLAY "total overflow" UPON SYSERR
        MOVE 3 TO RETURN-CODE
        STOP RUN
    END-ADD.

ADVANCE-NEXT.
    UNSTRING WS-NEXT DELIMITED BY "-" INTO WS-Y WS-M
    IF WS-M = 12
        MOVE 1 TO WS-M
        ADD 1 TO WS-Y
    ELSE
        ADD 1 TO WS-M
    END-IF
    *> Length of the new month = day before the 1st of the month after it.
    IF WS-M = 12
        COMPUTE WS-D8 = (WS-Y + 1) * 10000 + 101
    ELSE
        COMPUTE WS-D8 = WS-Y * 10000 + (WS-M + 1) * 100 + 1
    END-IF
    COMPUTE WS-D8 = FUNCTION DATE-OF-INTEGER(FUNCTION INTEGER-OF-DATE(WS-D8) - 1)
    COMPUTE WS-D = FUNCTION MOD(WS-D8, 100)
    IF WS-DAY < WS-D
        MOVE WS-DAY TO WS-D
    END-IF
    MOVE WS-Y TO WS-NEXT(1:4)
    MOVE "-" TO WS-NEXT(5:1)
    MOVE WS-M TO WS-NEXT(6:2)
    MOVE "-" TO WS-NEXT(8:1)
    MOVE WS-D TO WS-NEXT(9:2).
